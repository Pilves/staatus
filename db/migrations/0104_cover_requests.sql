-- M30-WP3 (ADR 0068): a manager's Ask to cover for an open published shift.
DO $$
BEGIN
  CREATE TYPE "scheduling"."cover_request_status" AS ENUM('pending', 'accepted', 'declined', 'withdrawn', 'expired', 'confirmed');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "scheduling"."cover_request" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"shift_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"status" "scheduling"."cover_request_status" DEFAULT 'pending' NOT NULL,
	"requested_by_user_id" uuid,
	"expires_at" timestamp with time zone NOT NULL,
	"responded_at" timestamp with time zone,
	"decided_by_user_id" uuid,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cover_request_expiry_ck" CHECK ("scheduling"."cover_request"."expires_at" > "scheduling"."cover_request"."created_at"),
	CONSTRAINT "cover_request_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."business"("id") ON DELETE cascade ON UPDATE no action,
	CONSTRAINT "cover_request_requested_by_user_id_user_id_fk" FOREIGN KEY ("requested_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action,
	CONSTRAINT "cover_request_decided_by_user_id_user_id_fk" FOREIGN KEY ("decided_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action,
	CONSTRAINT "cover_request_shift_fk" FOREIGN KEY ("shift_id","business_id") REFERENCES "scheduling"."shift"("id","business_id") ON DELETE cascade ON UPDATE no action,
	CONSTRAINT "cover_request_employee_fk" FOREIGN KEY ("employee_id","business_id") REFERENCES "public"."employee"("id","business_id") ON DELETE cascade ON UPDATE no action
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "cover_request_business_id_idx" ON "scheduling"."cover_request" USING btree ("business_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "cover_request_shift_id_idx" ON "scheduling"."cover_request" USING btree ("shift_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "cover_request_employee_id_idx" ON "scheduling"."cover_request" USING btree ("employee_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "cover_request_undecided_uq" ON "scheduling"."cover_request" USING btree ("shift_id","employee_id") WHERE "scheduling"."cover_request"."status" in ('pending', 'accepted');--> statement-breakpoint
ALTER TABLE "scheduling"."cover_request" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "scheduling"."cover_request" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY IF EXISTS "tenant_isolation" ON "scheduling"."cover_request";--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "scheduling"."cover_request" USING (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid) WITH CHECK (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid);
