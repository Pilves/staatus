import { createHash } from 'node:crypto';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import sharp, { type Metadata } from 'sharp';
import { task, taskAttachment, taskEvent } from '@/db/schema';
import type { Tx } from '@/db/tx';
import type { OwnerRequest, TenantStaffAccess } from '@/lib/auth/tenant-access';
import { uuidPattern } from '@/lib/people/input';
import {
  BUSINESS_ATTACHMENT_BYTES, MAX_ATTACHMENTS_PER_TASK, MAX_IMAGE_INPUT_BYTES, MAX_PDF_BYTES,
} from '../attachment-limits';
import { lockStaffTask, pathId, projectOfTask, Refusal, staff, staffProject, type Refused } from './core';
import { authorEmployeeIds, lockAuthor, recordChanges } from './events';

// Files on a task and in its comments (§3d.8, ADR 0065). An image is decoded,
// turned upright, stripped of every piece of metadata and stored as WebP; the
// original is never kept. A PDF is stored as sent and never parsed or rendered
// here. Every read rechecks the caller's access to the task's project.

const MAX_STORED_IMAGE_BYTES = 1024 * 1024;
const MAX_IMAGE_PIXELS = 25_000_000;
const MAX_NAME = 120;
/** Tried in order until the WebP fits; a photo of ordinary detail fits the first. */
const ENCODINGS: [edge: number, quality: number][] = [[2048, 80], [2048, 60], [1600, 60], [1024, 50]];

export type AttachmentKind = 'image' | 'pdf';
export type PreparedFile = { kind: AttachmentKind; contentType: string; name: string; bytes: Buffer };

export type AttachmentView = {
  id: string;
  kind: AttachmentKind;
  name: string;
  byteSize: number;
  /** The comment it belongs to, or null for the task's own. */
  eventId: string | null;
  createdAt: string;
  /** The serving route. Its digest changes the URL with the bytes and grants nothing. */
  url: string;
};

const viewColumns = {
  id: taskAttachment.id,
  kind: taskAttachment.kind,
  name: taskAttachment.name,
  byteSize: taskAttachment.byteSize,
  eventId: taskAttachment.eventId,
  createdAt: taskAttachment.createdAt,
  sha256: taskAttachment.sha256,
};

type ViewRow = { id: string; kind: AttachmentKind; name: string | null; byteSize: number; eventId: string | null; createdAt: Date; sha256: string | null };

const viewOf = (row: ViewRow): AttachmentView => ({
  id: row.id,
  kind: row.kind,
  name: row.name ?? '',
  byteSize: row.byteSize,
  eventId: row.eventId,
  createdAt: row.createdAt.toISOString(),
  url: `/api/owner/tasks/attachments/${row.id}?v=${row.sha256?.slice(0, 32) ?? ''}`,
});

/**
 * The name shown and offered on download: no control or direction-override
 * character (which could make "gpj.exe" read as "exe.jpg"), no path separator,
 * one space between words, at most 120 characters.
 */
export function displayName(raw: string, kind: AttachmentKind): string {
  const cleaned = raw.normalize('NFC')
    .replace(/[\p{Cc}؜‎‏‪-‮⁦-⁩\\/]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return [...cleaned].slice(0, MAX_NAME).join('').trim() || (kind === 'pdf' ? 'document.pdf' : 'image');
}

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** The type by its first bytes, never by the declared one; SVG, HTML and the rest are no type here. */
function sniff(bytes: Buffer): 'png' | 'jpeg' | 'webp' | 'gif' | 'heif' | 'pdf' | null {
  const ascii = (from: number, to: number) => bytes.toString('latin1', from, to);
  if (bytes.subarray(0, 8).equals(PNG)) return 'png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpeg';
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'webp';
  if (ascii(0, 6) === 'GIF87a' || ascii(0, 6) === 'GIF89a') return 'gif';
  // An ISO media container: AVIF is admitted below, HEIC (HEVC) and video are not.
  if (ascii(4, 8) === 'ftyp') return 'heif';
  if (ascii(0, 5) === '%PDF-') return 'pdf';
  return null;
}

/**
 * Validates and normalises an upload before any lock is taken: the decode is
 * the expensive part and needs no database. GIF and other animations keep
 * their first frame only (sharp reads one page unless asked for more).
 */
export async function prepareAttachment(file: unknown): Promise<PreparedFile | Refused> {
  if (!(file instanceof File) || file.size === 0) return { error: 'invalid_input' };
  if (file.size > MAX_IMAGE_INPUT_BYTES) return { error: 'too_large' };
  const input = Buffer.from(await file.arrayBuffer());
  const type = sniff(input);
  if (type === null) return { error: 'unsupported_type' };
  if (type === 'pdf') {
    if (input.length > MAX_PDF_BYTES) return { error: 'too_large' };
    return { kind: 'pdf', contentType: 'application/pdf', name: displayName(file.name, 'pdf'), bytes: input };
  }

  const options = { limitInputPixels: MAX_IMAGE_PIXELS, failOn: 'warning' as const };
  let metadata: Metadata;
  try {
    metadata = await sharp(input, options).metadata();
  } catch {
    return { error: type === 'heif' ? 'unsupported_type' : 'invalid_image' };
  }
  if (type === 'heif' && !(metadata.format === 'heif' && metadata.compression === 'av1')) return { error: 'unsupported_type' };
  if (metadata.format !== (type === 'heif' ? 'heif' : type) || !metadata.width || !metadata.height
    || metadata.width * metadata.height > MAX_IMAGE_PIXELS) {
    return { error: 'invalid_image' };
  }
  try {
    // Decode and orient the original once. The intermediate is at most 2048²
    // pixels, so each fallback works from a bounded raw buffer, not the upload.
    const decoded = await sharp(input, options).rotate()
      .resize(2048, 2048, { fit: 'inside', withoutEnlargement: true })
      .raw().toBuffer({ resolveWithObject: true });
    for (const [edge, quality] of ENCODINGS) {
      const bytes = await sharp(decoded.data, { raw: {
        width: decoded.info.width, height: decoded.info.height, channels: decoded.info.channels,
      } })
        .resize(edge, edge, { fit: 'inside', withoutEnlargement: true })
        .webp({ quality })
        .toBuffer();
      if (bytes.length <= MAX_STORED_IMAGE_BYTES) {
        return { kind: 'image', contentType: 'image/webp', name: displayName(file.name, 'image'), bytes };
      }
    }
  } catch {
    // A file whose header reads but whose pixels do not.
  }
  return { error: 'invalid_image' };
}

/**
 * The write, inside a staff operation. The project is locked first, as every
 * write there is (§3d.3 "Order"), which refuses an archived project and orders
 * uploads on one task. Then the uploader's own person record is share-locked
 * as a comment's author is, so an erasure of it either waits for this upload
 * and removes it or is waited for and refuses it (§3d.6). Last, a lock per
 * business orders uploads across projects, so two cannot both take the last
 * space; erasure does not take it. A removed file counts for nothing.
 */
export async function writeAttachment(
  tx: Tx, access: TenantStaffAccess, taskId: string, file: PreparedFile, eventId: string | null, authorIds?: string[],
): Promise<AttachmentView> {
  const { businessId } = access;
  const { task: row } = await lockStaffTask(tx, access, taskId);
  if (eventId !== null) {
    const [comment] = await tx.select({ id: taskEvent.id }).from(taskEvent).where(and(
      eq(taskEvent.businessId, businessId), eq(taskEvent.id, eventId), eq(taskEvent.taskId, row.id),
      eq(taskEvent.kind, 'comment'), eq(taskEvent.actorUserId, access.userId),
    ));
    if (!comment) throw new Refusal('invalid_input');
  }
  await lockAuthor(tx, businessId, access.userId, undefined, authorIds);
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('tasks-attachment-cap:' || ${businessId}, 0))`);
  const { rows } = await tx.execute(sql`
    select count(*) filter (where task_id = ${row.id}) as on_task, coalesce(sum(byte_size), 0) as used
    from tasks.attachment where business_id = ${businessId} and removed_at is null`);
  const [usage] = rows as { on_task: string; used: string }[];
  if (Number(usage.on_task) >= MAX_ATTACHMENTS_PER_TASK) throw new Refusal('attachment_limit');
  if (Number(usage.used) + file.bytes.length > BUSINESS_ATTACHMENT_BYTES) throw new Refusal('storage_full');

  const [created] = await tx.insert(taskAttachment).values({
    businessId,
    taskId: row.id,
    eventId,
    uploadedByUserId: access.userId,
    kind: file.kind,
    contentType: file.contentType,
    name: file.name,
    byteSize: file.bytes.length,
    sha256: createHash('sha256').update(file.bytes).digest('hex'),
    bytes: file.bytes,
  }).returning(viewColumns);
  await recordChanges(tx, businessId, access.userId, [{ taskId: row.id, field: 'attachment', before: null, after: created.id }]);
  return viewOf(created);
}

/** §3d.8 upload: `file`, and `eventId` for a file on the caller's own comment on this task. */
export async function addAttachment(request: OwnerRequest, taskId: string, input: { file: unknown; eventId: unknown }) {
  // Capture the linked person before decoding, so erasure during the decode
  // cannot make this request look like one from staff without a person record.
  const initial = await staff(request, async (tx, access) => {
    const checked = pathId(taskId);
    await staffProject(tx, access, await projectOfTask(tx, access.businessId, checked), true);
    return { id: checked, businessId: access.businessId, userId: access.userId,
      authorIds: await authorEmployeeIds(tx, access.businessId, access.userId) };
  });
  if ('error' in initial) return initial;
  if (input.eventId !== null && (typeof input.eventId !== 'string' || !uuidPattern.test(input.eventId))) {
    return { error: 'invalid_input' as const };
  }
  const eventId = input.eventId === null ? null : input.eventId.toLowerCase();
  const file = await prepareAttachment(input.file);
  if ('error' in file) return file;
  return staff(request, async (tx, access) => {
    if (access.businessId !== initial.businessId || access.userId !== initial.userId) throw new Refusal('forbidden');
    return { attachment: await writeAttachment(tx, access, initial.id, file, eventId, initial.authorIds) };
  });
}

/**
 * §3d.8 remove, by staff with access to the project. The row stays with its
 * name and without its bytes, so the feed can still say what was removed.
 */
export async function removeAttachment(request: OwnerRequest, attachmentId: string) {
  return staff(request, async (tx, access) => {
    const id = pathId(attachmentId);
    const { businessId } = access;
    const [peek] = await tx.select({ taskId: taskAttachment.taskId }).from(taskAttachment)
      .where(and(eq(taskAttachment.businessId, businessId), eq(taskAttachment.id, id)));
    if (!peek) throw new Refusal('not_found');
    const { task: row } = await lockStaffTask(tx, access, peek.taskId);
    const [removed] = await tx.update(taskAttachment).set({ bytes: null, sha256: null, removedAt: sql`now()` })
      .where(and(eq(taskAttachment.businessId, businessId), eq(taskAttachment.id, id), isNull(taskAttachment.removedAt)))
      .returning({ id: taskAttachment.id });
    if (!removed) throw new Refusal('not_found');
    await recordChanges(tx, businessId, access.userId, [{ taskId: row.id, field: 'attachment', before: id, after: null }]);
    return { removed: true as const };
  });
}

/**
 * The bytes for the serving route: the caller's access to the task's project
 * is rechecked on every request. `version`, when given, must match the digest
 * the URL was issued with; it only keeps a stale URL from serving new bytes.
 */
export async function readAttachment(request: OwnerRequest, attachmentId: string, version: string | null) {
  return staff(request, async (tx, access) => {
    const id = pathId(attachmentId);
    const [row] = await tx.select({
      projectId: task.projectId,
      kind: taskAttachment.kind,
      contentType: taskAttachment.contentType,
      name: taskAttachment.name,
      sha256: taskAttachment.sha256,
      bytes: taskAttachment.bytes,
    }).from(taskAttachment)
      .innerJoin(task, and(eq(task.id, taskAttachment.taskId), eq(task.businessId, taskAttachment.businessId)))
      .where(and(eq(taskAttachment.businessId, access.businessId), eq(taskAttachment.id, id)));
    if (!row) throw new Refusal('not_found');
    await staffProject(tx, access, row.projectId, false);
    if (!row.bytes || !row.sha256 || (version !== null && version !== row.sha256.slice(0, 32))) throw new Refusal('not_found');
    return { kind: row.kind, contentType: row.contentType, name: row.name ?? '', bytes: row.bytes };
  });
}

/** A task's files still there, oldest first, for `getTask`. */
export async function attachmentsOf(tx: Tx, businessId: string, taskId: string): Promise<AttachmentView[]> {
  const rows = await tx.select(viewColumns).from(taskAttachment)
    .where(and(eq(taskAttachment.businessId, businessId), eq(taskAttachment.taskId, taskId), isNull(taskAttachment.removedAt)))
    .orderBy(asc(taskAttachment.createdAt), asc(taskAttachment.id));
  return rows.map(viewOf);
}
