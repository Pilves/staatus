CREATE TYPE "public"."access_role" AS ENUM('owner', 'location_manager', 'employee');--> statement-breakpoint
CREATE TYPE "public"."module_name" AS ENUM('scheduling');--> statement-breakpoint
CREATE TABLE "business" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" varchar(200) NOT NULL,
	"subdomain" varchar(63) NOT NULL,
	"logo_url" text,
	"accent_color" varchar(7),
	"data_retention_weeks" integer DEFAULT 156 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "business_subdomain_unique" UNIQUE("subdomain")
);
--> statement-breakpoint
CREATE TABLE "business_modules" (
	"business_id" uuid NOT NULL,
	"module_name" "module_name" NOT NULL,
	"enabled_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "business_modules_business_id_module_name_pk" PRIMARY KEY("business_id","module_name")
);
--> statement-breakpoint
CREATE TABLE "employee" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"first_name" varchar(100) NOT NULL,
	"last_name" varchar(100) NOT NULL,
	"email" varchar(320),
	"phone" varchar(40),
	"date_of_birth" text,
	"is_minor" boolean DEFAULT false NOT NULL,
	"gcal_email" text,
	"min_weekly_hours" integer,
	"max_weekly_hours" integer,
	"pay_rate" text,
	"user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "employee_location" (
	"business_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	CONSTRAINT "employee_location_employee_id_location_id_pk" PRIMARY KEY("employee_id","location_id")
);
--> statement-breakpoint
CREATE TABLE "employee_role" (
	"business_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"role_id" uuid NOT NULL,
	CONSTRAINT "employee_role_employee_id_role_id_pk" PRIMARY KEY("employee_id","role_id")
);
--> statement-breakpoint
CREATE TABLE "location" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"name" varchar(200) NOT NULL,
	"gcal_calendar_id" text,
	"accounting_period_weeks" integer DEFAULT 4 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "membership" (
	"user_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"role" "access_role" DEFAULT 'employee' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "membership_user_id_business_id_pk" PRIMARY KEY("user_id","business_id")
);
--> statement-breakpoint
CREATE TABLE "role" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"name" varchar(100) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "user" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" varchar(320) NOT NULL,
	"password_hash" text,
	"is_platform_admin" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "user_locations" (
	"business_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_locations_user_id_location_id_pk" PRIMARY KEY("user_id","location_id")
);
--> statement-breakpoint
ALTER TABLE "business_modules" ADD CONSTRAINT "business_modules_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."business"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employee" ADD CONSTRAINT "employee_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."business"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employee" ADD CONSTRAINT "employee_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employee_location" ADD CONSTRAINT "employee_location_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."business"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employee_location" ADD CONSTRAINT "employee_location_employee_id_employee_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employee"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employee_location" ADD CONSTRAINT "employee_location_location_id_location_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."location"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employee_role" ADD CONSTRAINT "employee_role_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."business"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employee_role" ADD CONSTRAINT "employee_role_employee_id_employee_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employee"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employee_role" ADD CONSTRAINT "employee_role_role_id_role_id_fk" FOREIGN KEY ("role_id") REFERENCES "public"."role"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "location" ADD CONSTRAINT "location_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."business"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "membership" ADD CONSTRAINT "membership_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "membership" ADD CONSTRAINT "membership_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."business"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role" ADD CONSTRAINT "role_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."business"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_locations" ADD CONSTRAINT "user_locations_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."business"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_locations" ADD CONSTRAINT "user_locations_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_locations" ADD CONSTRAINT "user_locations_location_id_location_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."location"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "employee_business_id_idx" ON "employee" USING btree ("business_id");--> statement-breakpoint
CREATE INDEX "employee_user_id_idx" ON "employee" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "employee_location_business_id_idx" ON "employee_location" USING btree ("business_id");--> statement-breakpoint
CREATE INDEX "employee_role_business_id_idx" ON "employee_role" USING btree ("business_id");--> statement-breakpoint
CREATE INDEX "location_business_id_idx" ON "location" USING btree ("business_id");--> statement-breakpoint
CREATE INDEX "membership_business_id_idx" ON "membership" USING btree ("business_id");--> statement-breakpoint
CREATE INDEX "role_business_id_idx" ON "role" USING btree ("business_id");--> statement-breakpoint
CREATE UNIQUE INDEX "role_business_id_name_uq" ON "role" USING btree ("business_id","name");--> statement-breakpoint
CREATE INDEX "user_locations_business_id_idx" ON "user_locations" USING btree ("business_id");--> statement-breakpoint

-- Row-level security (Scheduling.md §2.1).
--
-- `business` (the tenant root) and `user` (the global login identity) carry no
-- RLS by design: the subdomain resolver reads `business` before any tenant
-- context exists (§2.3), platform admins span all tenants (§3.6), and identity
-- is per-business-scoped via `membership`, not stored on a single business_id.
--
-- Every other table is tenant-scoped and gets FORCE ROW LEVEL SECURITY so the
-- policy also applies to the table owner (the app role must NOT be a
-- superuser, or RLS is bypassed entirely — provision a dedicated non-superuser
-- app role before the isolation test).
--
-- The predicate is
--   business_id = nullif(current_setting('app.current_business_id', true), '')::uuid
-- `current_setting(..., true)` returns NULL on a pristine connection, but the
-- EMPTY STRING on any pooled connection that has previously served a tenant:
-- Postgres remembers a custom GUC was assigned and resets it to '' rather than
-- unsetting it. `''::uuid` throws "invalid input syntax for type uuid", which
-- would turn a no-context query into an error instead of a clean zero-row deny
-- — a crash that depends on pool history. `nullif(..., '')` collapses both NULL
-- and '' to NULL, so the comparison is NULL → zero rows, always. The `::uuid`
-- cast sits on the right side so the btree index on business_id stays usable
-- (casting the business_id column itself would defeat it).
--
-- Databases created before this migration may carry an empty-string baseline
-- (ALTER DATABASE ... SET app.current_business_id = ''). The policy above denies
-- safely either way, but reset it to keep the session state clean:
DO $$
BEGIN
  EXECUTE format('ALTER DATABASE %I RESET app.current_business_id', current_database());
EXCEPTION WHEN insufficient_privilege THEN
  RAISE NOTICE 'skipping GUC baseline reset (no privilege); ensure no empty-string baseline exists';
END $$;--> statement-breakpoint

DO $$
DECLARE
  tbl text;
  predicate text :=
    'business_id = nullif(current_setting(''app.current_business_id'', true), '''')::uuid';
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'location', 'employee', 'role', 'membership',
    'user_locations', 'employee_location', 'employee_role', 'business_modules'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tbl);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (%s) WITH CHECK (%s)',
      tbl, predicate, predicate
    );
  END LOOP;
END $$;