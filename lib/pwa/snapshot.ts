/**
 * The "last known next shifts" the employee home leaves on the device for the
 * offline page. Browser storage is per origin, and every tenant is
 * its own subdomain, so a tenant never reads another's; the key still names
 * tenant and user so a second person on a shared phone replaces the first
 * rather than joining them. The rows are already formatted text: offline
 * there is no time zone or message catalogue to format with.
 */
export type SnapshotShift = { time: string; day: string; where: string; status: string };
export type ShiftSnapshot = { savedAt: string; shifts: SnapshotShift[] };

const PREFIX = 'olek:next-shifts:';

export function snapshotKey(tenant: string, userId: string) {
  return `${PREFIX}${tenant}:${userId}`;
}

function keys(storage: Storage) {
  return Array.from({ length: storage.length }, (_, index) => storage.key(index))
    .filter((key): key is string => key?.startsWith(PREFIX) ?? false);
}

/** One snapshot per device: writing one drops every other person's. */
export function writeSnapshot(storage: Storage, key: string, snapshot: ShiftSnapshot) {
  for (const other of keys(storage)) if (other !== key) storage.removeItem(other);
  storage.setItem(key, JSON.stringify(snapshot));
}

/** The stored text, unparsed, so a React store read returns a stable value. */
export function findSnapshot(storage: Storage, tenant: string): string | null {
  const key = keys(storage).find((candidate) => candidate.startsWith(`${PREFIX}${tenant}:`));
  return key ? storage.getItem(key) : null;
}

export function parseSnapshot(raw: string | null): ShiftSnapshot | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as ShiftSnapshot;
    return typeof value?.savedAt === 'string' && Array.isArray(value.shifts) ? value : null;
  } catch {
    return null;
  }
}

/** Sign-out and the login page call this; nothing of the last person stays behind. */
export function clearSnapshots(storage = deviceStorage()) {
  try {
    if (storage) for (const key of keys(storage)) storage.removeItem(key);
  } catch {
    // Storage that cannot be read holds nothing to clear.
  }
}

/** Storage can be missing or throw (private mode, blocked site data); the page never depends on it. */
export function deviceStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}
