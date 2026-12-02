-- Expiring proof of mailbox ownership before a tenant exists.
CREATE TABLE IF NOT EXISTS "workspace_signup" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" varchar(320) NOT NULL,
	"business_name" varchar(200) NOT NULL,
	"subdomain" varchar(63) NOT NULL,
	"token_hash" varchar(64),
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workspace_signup_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "workspace_signup_expiry_idx" ON "workspace_signup" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "workspace_signup_email_created_idx" ON "workspace_signup" USING btree ("email","created_at");