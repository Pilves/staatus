import { randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from 'node:crypto';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { withTenantContext } from '../../../db/client';
import { employee, kioskDevice, location } from '../../../db/schema/index';
import type { Tx } from '../../../db/tx';
import { employeeAccess } from '@/lib/auth/employee-access';
import { kioskAccess, type KioskAccessError, type KioskIdentity } from '@/lib/auth/kiosk-access';
import { ownerAccess, type OwnerAccessError, type OwnerRequest } from '@/lib/auth/owner-access';
import { pinFailed, pinLocked, pinSucceeded } from '@/lib/auth/rate-limit';
import { hashToken } from '@/lib/auth/session';
import { readableEmployee, tenantStaffAccess } from '@/lib/auth/tenant-access';
import { uuidPattern } from '@/lib/people/input';
import { leftBy } from '@/lib/people/left';
import { tenantTimeZone } from '../../scheduling/server/attendance-read';
import { clockInForEmployee, clockOutForEmployee, openEntryFor, type ClockError, type TimeEntryView } from './clock';
import { requireAttendanceEnabled } from './module-gate';

// The kiosk (attendance §3b.4 and §3b.6): a tablet enrolled by the
// owner for one location, on which an employee picks their name and types a
// PIN. Two authorities meet here. Enrolment, revocation and the owner's PIN
// field are `ownerAccess`; the employee's own PIN field is `employeeAccess`;
// the screen itself and every clock through it are `kioskAccess`, which names
// a device and a location and nothing more.

// --- PIN hashing --------------------------------------------------------------
//
// scrypt from node:crypto rather than the bcrypt helper: `hashPassword` refuses
// anything under twelve characters, and bcrypt at cost 12 measured ~250 ms per
// verify on the CI host (x86, likely more on the ARM box), which the kiosk pays
// twice per clock — once to show the button, once to press it. scrypt at
// N=2^15, r=8, p=1 with a 16-byte per-employee salt measured ~100 ms and is the
// same class of memory-hard KDF. What actually protects a four-digit PIN is the
// lockout in `lib/auth/rate-limit.ts`; the hash only keeps a leaked column from
// being a table of PINs.
const SCRYPT = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 } as const;
const KEY_BYTES = 32;

const scryptAsync = (pin: string, salt: Buffer, length: number, options: ScryptOptions) =>
  new Promise<Buffer>((resolve, reject) => {
    scrypt(pin, salt, length, options, (error, key) => (error ? reject(error) : resolve(key)));
  });

export async function hashPin(pin: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scryptAsync(pin, salt, KEY_BYTES, SCRYPT);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64url')}$${key.toString('base64url')}`;
}

export async function verifyPin(pin: string, stored: string | null): Promise<boolean> {
  if (!stored) return false;
  const [scheme, n, r, p, salt, key] = stored.split('$');
  if (scheme !== 'scrypt' || !salt || !key) return false;
  const expected = Buffer.from(key, 'base64url');
  const actual = await scryptAsync(pin, Buffer.from(salt, 'base64url'), expected.length, {
    N: Number(n), r: Number(r), p: Number(p), maxmem: SCRYPT.maxmem,
  });
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

// --- PIN setting ----------------------------------------------------------------

export type KioskPinError = OwnerAccessError | 'invalid_request' | 'invalid_pin' | 'erased' | 'attendance_disabled' | 'subscription_required';

/** Four to six digits; null clears it. Never echoed back: the answer is only whether one is set. */
const pinInput = z.object({
  pin: z.union([z.string().regex(/^\d{4,6}$/), z.null()]),
}).strict();

async function writePin(tx: Tx, businessId: string, employeeId: string, pin: string | null) {
  const denied = requireAttendanceEnabled();
  if (denied && pin !== null) return denied;
  await tx.update(employee)
    .set({ kioskPinHash: pin === null ? null : await hashPin(pin) })
    .where(and(eq(employee.id, employeeId), eq(employee.businessId, businessId)));
  return { set: pin !== null };
}

async function pinIsSet(tx: Tx, businessId: string, employeeId: string): Promise<boolean> {
  const [row] = await tx.select({ hash: employee.kioskPinHash }).from(employee)
    .where(and(eq(employee.id, employeeId), eq(employee.businessId, businessId)));
  return row?.hash != null;
}

/** The owner sets or clears one person's PIN from the person page. */
export async function setEmployeeKioskPin(
  request: OwnerRequest, employeeId: string, body: unknown,
): Promise<{ set: boolean } | { error: KioskPinError }> {
  const access = await tenantStaffAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(employeeId)) return { error: 'not_found' };
  const parsed = pinInput.safeParse(body);
  if (!parsed.success) return { error: parsed.error.issues.some((issue) => issue.path[0] === 'pin') ? 'invalid_pin' : 'invalid_request' };

  return withTenantContext(access.businessId, async (tx) => {
    const readable = await readableEmployee(tx, access, employeeId);
    if (readable !== 'ok') return { error: readable };
    return writePin(tx, access.businessId, employeeId, parsed.data.pin);
  });
}

/** Whether a PIN is set, for the owner's person page; null when the module is off or the read is refused. */
export async function readEmployeeKioskPin(request: OwnerRequest, employeeId: string): Promise<{ set: boolean } | null> {
  const access = await tenantStaffAccess(request);
  if ('error' in access || !uuidPattern.test(employeeId)) return null;
  return withTenantContext(access.businessId, async (tx) => {
    if (requireAttendanceEnabled()) return null;
    if (await readableEmployee(tx, access, employeeId) !== 'ok') return null;
    return { set: await pinIsSet(tx, access.businessId, employeeId) };
  });
}

/** The employee sets or clears their own PIN on Me. */
export async function setMyKioskPin(
  request: OwnerRequest, body: unknown,
): Promise<{ set: boolean } | { error: KioskPinError }> {
  const access = await employeeAccess(request);
  if ('error' in access) return access;
  const parsed = pinInput.safeParse(body);
  if (!parsed.success) return { error: parsed.error.issues.some((issue) => issue.path[0] === 'pin') ? 'invalid_pin' : 'invalid_request' };
  return withTenantContext(access.businessId, (tx) => writePin(tx, access.businessId, access.employeeId, parsed.data.pin));
}

export async function readMyKioskPin(request: OwnerRequest): Promise<{ set: boolean } | null> {
  const access = await employeeAccess(request);
  if ('error' in access) return null;
  return withTenantContext(access.businessId, async (tx) => {
    if (requireAttendanceEnabled()) return null;
    return { set: await pinIsSet(tx, access.businessId, access.employeeId) };
  });
}

// --- Devices (owner) ----------------------------------------------------------------

export type KioskDeviceView = {
  id: string;
  locationId: string;
  name: string;
  createdAt: string;
  lastSeenAt: string | null;
};

export type KioskDeviceError = OwnerAccessError | 'invalid_request' | 'unknown_location' | 'attendance_disabled' | 'subscription_required';

const enrolInput = z.object({
  locationId: z.string().regex(uuidPattern),
  name: z.string().trim().min(1).max(100),
}).strict();

const deviceColumns = {
  id: kioskDevice.id, locationId: kioskDevice.locationId, name: kioskDevice.name,
  createdAt: kioskDevice.createdAt, lastSeenAt: kioskDevice.lastSeenAt,
};

const toDeviceView = (row: { id: string; locationId: string; name: string; createdAt: Date; lastSeenAt: Date | null }): KioskDeviceView => ({
  ...row, createdAt: row.createdAt.toISOString(), lastSeenAt: row.lastSeenAt?.toISOString() ?? null,
});

/**
 * Turns the owner's current device into a kiosk for one location. The token
 * leaves the server exactly once, in the cookie the route sets; the row keeps
 * only its sha256 digest, like a session.
 */
export async function enrolKioskDevice(
  request: OwnerRequest, body: unknown,
): Promise<{ device: KioskDeviceView; token: string } | { error: KioskDeviceError }> {
  const access = await ownerAccess(request);
  if ('error' in access) return access;
  const parsed = enrolInput.safeParse(body);
  if (!parsed.success) return { error: 'invalid_request' };
  const { locationId, name } = parsed.data;

  return withTenantContext(access.businessId, async (tx) => {
    const disabled = requireAttendanceEnabled();
    if (disabled) return disabled;
    const [place] = await tx.select({ id: location.id }).from(location)
      .where(and(eq(location.id, locationId), eq(location.businessId, access.businessId)));
    if (!place) return { error: 'unknown_location' as const };

    const token = randomBytes(32).toString('base64url');
    const [row] = await tx.insert(kioskDevice).values({
      businessId: access.businessId, locationId, name, tokenHash: hashToken(token), createdByUserId: access.userId,
    }).returning(deviceColumns);
    return { device: toDeviceView(row), token };
  });
}

/** Every live device of the tenant, newest first; revoked rows stay in the table but not in the list. */
export async function listKioskDevices(
  request: OwnerRequest,
): Promise<{ devices: KioskDeviceView[] } | { error: KioskDeviceError }> {
  const access = await ownerAccess(request);
  if ('error' in access) return access;
  return withTenantContext(access.businessId, async (tx) => {
    const disabled = requireAttendanceEnabled();
    if (disabled) return disabled;
    const rows = await tx.select(deviceColumns).from(kioskDevice)
      .where(and(eq(kioskDevice.businessId, access.businessId), isNull(kioskDevice.revokedAt)))
      .orderBy(desc(kioskDevice.createdAt));
    return { devices: rows.map(toDeviceView) };
  });
}

/** Disconnects a device: the row stays, and the tablet says so on its next request. */
export async function revokeKioskDevice(
  request: OwnerRequest, deviceId: string,
): Promise<{ device: KioskDeviceView } | { error: KioskDeviceError }> {
  const access = await ownerAccess(request);
  if ('error' in access) return access;
  if (!uuidPattern.test(deviceId)) return { error: 'not_found' };
  return withTenantContext(access.businessId, async (tx) => {
    const [row] = await tx.update(kioskDevice).set({ revokedAt: new Date() })
      .where(and(eq(kioskDevice.id, deviceId), eq(kioskDevice.businessId, access.businessId), isNull(kioskDevice.revokedAt)))
      .returning(deviceColumns);
    return row ? { device: toDeviceView(row) } : { error: 'not_found' as const };
  });
}

// --- The kiosk itself -------------------------------------------------------------

export type KioskPerson = { id: string; label: string };

export type KioskScreen = {
  locationName: string;
  timeZone: string;
  /** The location's people who are neither erased nor gone (ADR 0061), first name and last initial, alphabetical. */
  employees: KioskPerson[];
};

export type KioskError = KioskAccessError | ClockError | 'invalid_request' | 'wrong_pin' | 'pin_locked';

/** "Mari T." — a first name and an initial are enough to find yourself on a wall of tiles, and nothing more is shown. */
const label = (firstName: string, lastName: string) => `${firstName} ${lastName.trim().charAt(0).toUpperCase()}${lastName.trim() ? '.' : ''}`;

async function peopleAt(tx: Tx, businessId: string, locationId: string) {
  const { rows } = await tx.execute(sql`
    select e.id, e.first_name, e.last_name
    from public.employee e
    join public.employee_location el on el.employee_id = e.id and el.business_id = e.business_id
    where e.business_id = ${businessId} and el.location_id = ${locationId} and e.erased_at is null
      and not ${leftBy('e', sql`now()`)}
    order by lower(e.first_name), lower(e.last_name), e.id
  `);
  return rows.map((row) => ({ id: String(row.id), label: label(String(row.first_name), String(row.last_name)) }));
}

export async function getKioskScreen(request: OwnerRequest): Promise<KioskScreen | { error: KioskAccessError }> {
  const access = await kioskAccess(request);
  if ('error' in access) return access;
  return withTenantContext(access.businessId, async (tx) => {
    const [place] = await tx.select({ name: location.name }).from(location)
      .where(and(eq(location.id, access.locationId), eq(location.businessId, access.businessId)));
    return {
      locationName: place?.name ?? '',
      timeZone: await tenantTimeZone(tx, access.businessId),
      employees: await peopleAt(tx, access.businessId, access.locationId),
    };
  });
}

const pinAttempt = z.object({
  employeeId: z.string().regex(uuidPattern),
  pin: z.string().regex(/^\d{4,6}$/),
}).strict();

const clockAttempt = pinAttempt.extend({ action: z.enum(['in', 'out']) }).strict();

/**
 * One PIN check, keyed per device and per employee. Every refusal is the same
 * `wrong_pin`: a name that is not at this location, a person with no PIN yet
 * and a wrong digit must not be told apart from the tablet, or the tablet
 * becomes a way to enumerate who has set one.
 */
async function checkPin(
  tx: Tx, access: KioskIdentity, employeeId: string, pin: string,
): Promise<{ id: string; label: string; userId: string | null } | { error: 'wrong_pin' | 'pin_locked' }> {
  const keys = [`device:${access.deviceId}`, `employee:${employeeId}`];
  if (pinLocked(keys)) return { error: 'pin_locked' };
  // Counted before the PIN is verified, and taken back by a correct one: the
  // read and the hash below are awaited, and a count written only after them
  // would let any number of guesses sent together all pass the lock.
  pinFailed(keys);
  const { rows } = await tx.execute(sql`
    select e.id, e.first_name, e.last_name, e.user_id, e.kiosk_pin_hash
    from public.employee e
    join public.employee_location el on el.employee_id = e.id and el.business_id = e.business_id
    where e.business_id = ${access.businessId} and e.id = ${employeeId}
      and el.location_id = ${access.locationId} and e.erased_at is null
      and not ${leftBy('e', sql`now()`)}
  `);
  const row = rows[0];
  const ok = row ? await verifyPin(pin, row.kiosk_pin_hash === null ? null : String(row.kiosk_pin_hash)) : false;
  if (!ok) return { error: 'wrong_pin' };
  pinSucceeded(keys);
  return { id: String(row.id), label: label(String(row.first_name), String(row.last_name)), userId: row.user_id === null ? null : String(row.user_id) };
}

export type KioskState = { employee: KioskPerson; open: TimeEntryView | null };

/** After the PIN: who this is and whether the one button reads Clock in or Clock out. */
export async function kioskVerifyPin(request: OwnerRequest, body: unknown): Promise<KioskState | { error: KioskError }> {
  const access = await kioskAccess(request);
  if ('error' in access) return access;
  const parsed = pinAttempt.safeParse(body);
  if (!parsed.success) return { error: 'invalid_request' };
  return withTenantContext(access.businessId, async (tx) => {
    const person = await checkPin(tx, access, parsed.data.employeeId, parsed.data.pin);
    if ('error' in person) return person;
    return { employee: { id: person.id, label: person.label }, open: await openEntryFor(tx, access.businessId, person.id) };
  });
}

/**
 * The tap itself. The PIN travels again and is checked again: the kiosk keeps
 * no state between the two calls, so there is nothing a second tablet could
 * replay, and the clock is the same `clockInForEmployee` / `clockOutForEmployee`
 * write the portal's own buttons end in.
 */
export async function kioskClock(request: OwnerRequest, body: unknown): Promise<{ entry: TimeEntryView } | { error: KioskError }> {
  const access = await kioskAccess(request);
  if ('error' in access) return access;
  const parsed = clockAttempt.safeParse(body);
  if (!parsed.success) return { error: 'invalid_request' };
  return withTenantContext(access.businessId, async (tx) => {
    const person = await checkPin(tx, access, parsed.data.employeeId, parsed.data.pin);
    if ('error' in person) return person;
    return parsed.data.action === 'in'
      ? clockInForEmployee(tx, { businessId: access.businessId, employeeId: person.id, locationId: access.locationId, createdByUserId: person.userId })
      : clockOutForEmployee(tx, { businessId: access.businessId, employeeId: person.id });
  });
}
