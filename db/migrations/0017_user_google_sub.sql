-- Google SSO (Scheduling.md §2.4, §3.6). Holds the Google `sub` of the account
-- that signed in, written only when a verified Google email already matches an
-- existing user. Nullable and with no backfill: password login stays the
-- baseline, SSO never creates an account, and most users will never link one.
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "google_sub" varchar(255);--> statement-breakpoint
-- One Google identity owns at most one account. `ADD CONSTRAINT` has no
-- IF NOT EXISTS, so a re-run is absorbed the way drizzle's own generated
-- constraint blocks are; both error codes are possible because the constraint
-- also takes the name of its backing index.
DO $$ BEGIN
 ALTER TABLE "user" ADD CONSTRAINT "user_google_sub_unique" UNIQUE("google_sub");
EXCEPTION
 WHEN duplicate_table OR duplicate_object THEN null;
END $$;
