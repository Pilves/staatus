import { boolean, check, pgTable, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { business, user } from './public';
import { moduleName } from './enums';

export const moduleEntitlement = pgTable('module_entitlement', {
  businessId: uuid('business_id').notNull().references(() => business.id, { onDelete: 'cascade' }),
  moduleName: moduleName('module_name').notNull(),
  source: text('source').notNull(),
  validUntil: timestamp('valid_until', { withTimezone: true }),
}, (t) => [primaryKey({ columns: [t.businessId, t.moduleName] }),
  check('module_entitlement_source_ck', sql`${t.source} = 'stripe'`),
  check('module_entitlement_expiry_ck', sql`${t.source} = 'grandfathered' or ${t.validUntil} is not null`)]);

export const billingSubscription = pgTable('billing_subscription', {
  businessId: uuid('business_id').notNull().references(() => business.id, { onDelete: 'cascade' }),
  moduleName: moduleName('module_name').notNull(),
  stripeSubscriptionId: text('stripe_subscription_id').notNull().unique(),
  status: text('status').notNull(),
  cancelAtPeriodEnd: boolean('cancel_at_period_end').notNull().default(false),
  paidThrough: timestamp('paid_through', { withTimezone: true }),
  graceUntil: timestamp('grace_until', { withTimezone: true }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.businessId, t.moduleName] })]);

export const billingEvent = pgTable('billing_event', {
  eventId: text('event_id').primaryKey(),
  businessId: uuid('business_id').notNull().references(() => business.id, { onDelete: 'cascade' }),
  processedAt: timestamp('processed_at', { withTimezone: true }).notNull().defaultNow(),
});

/** Dedicated Stripe customer per donor and workspace. Never reuse a business billing customer. */
export const supportCustomer = pgTable('support_customer', {
  businessId: uuid('business_id').notNull().references(() => business.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  stripeCustomerId: text('stripe_customer_id').notNull().unique(),
}, t => [primaryKey({ columns: [t.businessId, t.userId] })]);
