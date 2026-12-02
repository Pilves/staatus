-- M56-WP14. Who changed a shift. `shift.lineage_id` names one shift across
-- versions: a new shift draws its own, and the next-version copy, the
-- generator's override copy, restore and undo carry it, so a shift's history
-- follows it into each version. Each existing shift draws its own here, so
-- history starts with this release. Review still matches versions by slot.
-- `shift_change` is append-only: scripts/grant-scheduling.sql leaves the app
-- role INSERT and SELECT on it and nothing else. Idempotent per ADR 0013.
ALTER TABLE "scheduling"."shift" ADD COLUMN IF NOT EXISTS "lineage_id" uuid DEFAULT gen_random_uuid() NOT NULL;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "scheduling"."shift_change" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "scheduling"."shift_change_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"lineage_id" uuid NOT NULL,
	"shift_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"actor_user_id" uuid,
	"actor_employee_id" uuid,
	"employee_id" uuid,
	"previous_employee_id" uuid,
	"time_range" "tstzrange" NOT NULL,
	"previous_time_range" "tstzrange",
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shift_change_kind_ck" CHECK ("kind" in ('create', 'assign', 'reassign', 'unassign', 'retime', 'remove', 'restore', 'publish', 'discard', 'auto_assign')),
	CONSTRAINT "shift_change_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."business"("id") ON DELETE cascade,
	CONSTRAINT "shift_change_actor_user_id_user_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."user"("id") ON DELETE set null,
	CONSTRAINT "shift_change_location_fk" FOREIGN KEY ("location_id","business_id") REFERENCES "public"."location"("id","business_id") ON DELETE cascade
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "shift_change_business_id_idx" ON "scheduling"."shift_change" USING btree ("business_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "shift_change_lineage_idx" ON "scheduling"."shift_change" USING btree ("business_id","lineage_id");--> statement-breakpoint
ALTER TABLE "scheduling"."shift_change" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "scheduling"."shift_change" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS tenant_isolation ON "scheduling"."shift_change";--> statement-breakpoint
CREATE POLICY tenant_isolation ON "scheduling"."shift_change"
  USING (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid)
  WITH CHECK (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid);
