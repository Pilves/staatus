import { sql } from 'drizzle-orm';
import { check, foreignKey, index, pgTable, text, timestamp, unique, uuid, varchar } from 'drizzle-orm/pg-core';
import { business, membership, user } from './public';

// Sessions authenticate global user identity; tenant authorization still requires
// membership checks. Like user, this table has no business_id or tenant RLS.
export const session = pgTable(
  'session',
  {
    tokenHash: text('token_hash').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index('session_user_id_idx').on(t.userId)],
);

// Before a workspace exists, an expiring registration belongs only to its
// prospective owner's mailbox. The worker mints the single-use email proof.
export const workspaceSignup = pgTable('workspace_signup', {
  id: uuid('id').primaryKey().defaultRandom(),
  email: varchar('email', { length: 320 }).notNull(),
  businessName: varchar('business_name', { length: 200 }).notNull(),
  subdomain: varchar('subdomain', { length: 63 }).notNull(),
  tokenHash: varchar('token_hash', { length: 64 }).unique(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index('workspace_signup_expiry_idx').on(t.expiresAt), index('workspace_signup_email_created_idx').on(t.email, t.createdAt)]);

// Password recovery belongs to the same global identity as sessions.
export const passwordResetToken = pgTable('password_reset_token', {
  tokenHash: text('token_hash').primaryKey(),
  userId: uuid('user_id')
    .notNull()
    .unique()
    .references(() => user.id, { onDelete: 'cascade' }),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
});

// One-click move from one workplace to another. The session cookie is host-only
// (`__Host-`), so a session on one tenant host cannot reach another; this is a
// single-use, short-lived token the target host trades for its own session.
// Tenant-scoped (RLS on business_id, the TARGET business): it is written and
// redeemed under the target's context. Both foreign keys cascade, so revoking
// the source session (sign out, password reset) or the membership kills it.
export const workplaceHandoff = pgTable(
  'workplace_handoff',
  {
    tokenHash: text('token_hash').primaryKey(),
    businessId: uuid('business_id').notNull(),
    userId: uuid('user_id').notNull(),
    sessionTokenHash: text('session_token_hash')
      .notNull()
      .references(() => session.tokenHash, { onDelete: 'cascade' }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'workplace_handoff_membership_fk',
      columns: [t.userId, t.businessId],
      foreignColumns: [membership.userId, membership.businessId],
    }).onDelete('cascade'),
    index('workplace_handoff_business_id_idx').on(t.businessId),
    index('workplace_handoff_session_token_hash_idx').on(t.sessionTokenHash),
  ],
);

/**
 * A named, scoped, expiring bearer credential an owner issues from Settings.
 *Only the SHA-256 digest is stored; `token_prefix` is the short
 * public part shown in the list so a person can tell tokens apart. Tenant-
 * scoped like every public table but `business` and `user`. The membership
 * foreign key cascades, so losing the role in the business kills the token,
 * and `lib/auth/tenant-access.ts` recomputes the issuer's authority on every
 * use, so a demotion narrows it at once.
 */
export const apiToken = pgTable(
  'api_token',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => business.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    name: varchar('name', { length: 100 }).notNull(),
    tokenPrefix: varchar('token_prefix', { length: 8 }).notNull(),
    tokenHash: varchar('token_hash', { length: 64 }).notNull().unique(),
    scopes: text('scopes').array().notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'api_token_membership_fk',
      columns: [t.userId, t.businessId],
      foreignColumns: [membership.userId, membership.businessId],
    }).onDelete('cascade'),
    index('api_token_business_id_idx').on(t.businessId),
    check('api_token_scopes_ck', sql`cardinality(${t.scopes}) >= 1 and ${t.scopes} <@ array['schedule:read','schedule:write','schedule:publish','people:read','people:write','attendance:read','requests:write','tasks:read','tasks:write']::text[]`),
  ],
);

/**
 * An AI app registered itself on this tenant host (RFC 7591, ADR 0069): a
 * public client, so no secret, only its name and the redirect URIs a code may
 * be sent to. The id is the OAuth `client_id`.
 */
export const agentClient = pgTable(
  'agent_client',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => business.id, { onDelete: 'cascade' }),
    clientName: varchar('client_name', { length: 200 }).notNull(),
    redirectUris: text('redirect_uris').array().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('agent_client_id_business_id_uq').on(t.id, t.businessId),
    check('agent_client_redirect_uris_ck', sql`cardinality(${t.redirectUris}) between 1 and 10`),
  ],
);

/**
 * One AI app an employee connected to their own account in one business
 * (ADR 0069): Claude or ChatGPT acting as that person through
 * `/api/mcp/me`. Tenant-scoped with forced RLS. The membership foreign key
 * cascades, so leaving the business deletes the grant; the person's authority
 * is recomputed from `employee.user_id` on every call besides, so erasure
 * (which severs that link) ends it at once. Revocation is a timestamp.
 */
export const agentGrant = pgTable(
  'agent_grant',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => business.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    /** The registered client the grant was issued to; null only for a grant made in code. */
    clientId: uuid('client_id'),
    clientName: varchar('client_name', { length: 200 }).notNull(),
    scopes: text('scopes').array().notNull(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'agent_grant_membership_fk',
      columns: [t.userId, t.businessId],
      foreignColumns: [membership.userId, membership.businessId],
    }).onDelete('cascade'),
    foreignKey({
      name: 'agent_grant_client_fk',
      columns: [t.clientId, t.businessId],
      foreignColumns: [agentClient.id, agentClient.businessId],
    }).onDelete('cascade'),
    unique('agent_grant_id_business_id_uq').on(t.id, t.businessId),
    index('agent_grant_user_idx').on(t.businessId, t.userId),
    check('agent_grant_scopes_ck', sql`cardinality(${t.scopes}) >= 1 and ${t.scopes} <@ array['employee:read','employee:write']::text[]`),
  ],
);

/** Digests of the bearer credentials a grant holds; the plain token is never stored. */
export const agentToken = pgTable(
  'agent_token',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id').notNull(),
    grantId: uuid('grant_id').notNull(),
    kind: varchar('kind', { length: 16 }).notNull(),
    tokenHash: varchar('token_hash', { length: 64 }).notNull().unique(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    /** Set when a refresh token is exchanged; presenting it again revokes the grant. */
    usedAt: timestamp('used_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'agent_token_grant_fk',
      columns: [t.grantId, t.businessId],
      foreignColumns: [agentGrant.id, agentGrant.businessId],
    }).onDelete('cascade'),
    index('agent_token_grant_idx').on(t.grantId),
    check('agent_token_kind_ck', sql`${t.kind} in ('access', 'refresh')`),
  ],
);

/**
 * A single-use authorization code (OAuth 2.1, ADR 0069): ten minutes, bound to
 * the client, the redirect URI, the PKCE challenge and the person who
 * consented. `grant_id` is set when it is exchanged, so a second exchange can
 * revoke what the first one issued.
 */
export const agentAuthorizationCode = pgTable(
  'agent_authorization_code',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id').notNull(),
    clientId: uuid('client_id').notNull(),
    userId: uuid('user_id').notNull(),
    codeHash: varchar('code_hash', { length: 64 }).notNull().unique(),
    codeChallenge: varchar('code_challenge', { length: 128 }).notNull(),
    redirectUri: text('redirect_uri').notNull(),
    scopes: text('scopes').array().notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    grantId: uuid('grant_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'agent_authorization_code_client_fk',
      columns: [t.clientId, t.businessId],
      foreignColumns: [agentClient.id, agentClient.businessId],
    }).onDelete('cascade'),
    foreignKey({
      name: 'agent_authorization_code_membership_fk',
      columns: [t.userId, t.businessId],
      foreignColumns: [membership.userId, membership.businessId],
    }).onDelete('cascade'),
    check('agent_authorization_code_scopes_ck', sql`cardinality(${t.scopes}) >= 1 and ${t.scopes} <@ array['employee:read','employee:write']::text[]`),
  ],
);
