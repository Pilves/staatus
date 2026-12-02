CREATE TABLE "demo_request" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_name" varchar(200) NOT NULL,
	"email" varchar(320) NOT NULL,
	"roster_size" varchar(8) NOT NULL,
	"message" text,
	"locale" varchar(2) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "employee" DROP CONSTRAINT "employee_desired_weekly_hours_ck";--> statement-breakpoint
ALTER TABLE "employee" ADD CONSTRAINT "employee_desired_weekly_hours_ck" CHECK ("employee"."desired_weekly_hours" is null or "employee"."desired_weekly_hours" between 1 and 168);