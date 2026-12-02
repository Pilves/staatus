// Task attachment limits (§3d.8, ADR 0065), shared by the server, the peek and
// the middleware, so a refusal and the sentence that explains it name one number.

const MiB = 1024 * 1024;

/** An image as sent, before it is decoded and re-encoded. */
export const MAX_IMAGE_INPUT_BYTES = 10 * MiB;
/** A PDF, stored as sent. */
export const MAX_PDF_BYTES = 5 * MiB;
/** Live files on one task; a removed one is a tombstone and counts for nothing. */
export const MAX_ATTACHMENTS_PER_TASK = 10;
/** Live bytes per business: the database and its backups grow with every file. */
export const BUSINESS_ATTACHMENT_BYTES = 250 * MiB;

/**
 * The serving route's policy: no script, no subresource, no framing. The
 * middleware sets it for `ATTACHMENT_PATH`, because Next keeps a CSP the
 * middleware set over one a route handler sets.
 */
export const ATTACHMENT_CSP = "sandbox; default-src 'none'; frame-ancestors 'none'";
export const ATTACHMENT_PATH = /^\/api\/owner\/tasks\/attachments\/[^/]+$/;
