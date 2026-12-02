CREATE TABLE "scheduling"."unfilled_shift" (
	"business_id" uuid NOT NULL,
	"shift_id" uuid PRIMARY KEY NOT NULL,
	"eligibility" integer DEFAULT 0 NOT NULL,
	"availability" integer DEFAULT 0 NOT NULL,
	"minor" integer DEFAULT 0 NOT NULL,
	"daily_rest" integer DEFAULT 0 NOT NULL,
	"weekly_rest" integer DEFAULT 0 NOT NULL,
	"max_hours" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
ALTER TABLE "scheduling"."unfilled_shift" ADD CONSTRAINT "unfilled_shift_business_id_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."business"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduling"."unfilled_shift" ADD CONSTRAINT "unfilled_shift_shift_fk" FOREIGN KEY ("shift_id","business_id") REFERENCES "scheduling"."shift"("id","business_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "unfilled_shift_business_id_idx" ON "scheduling"."unfilled_shift" USING btree ("business_id");--> statement-breakpoint
ALTER TABLE "scheduling"."staffing_target" ADD CONSTRAINT "staffing_target_times_ck" CHECK ("scheduling"."staffing_target"."end_time" > "scheduling"."staffing_target"."start_time");--> statement-breakpoint
ALTER TABLE "scheduling"."unfilled_shift" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "scheduling"."unfilled_shift" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "scheduling"."unfilled_shift"
  USING (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid)
  WITH CHECK (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid);
