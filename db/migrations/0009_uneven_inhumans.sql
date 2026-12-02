ALTER TABLE "employee" ADD COLUMN "compulsory_education" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- Existing minors predate the column, so assume they are still in compulsory
-- education: that selects the strictest brackets. The column default is the
-- permissive answer, which for an already-recorded minor would quietly widen
-- what the generator may schedule; an owner who knows better unticks the box.
UPDATE "employee" SET "compulsory_education" = true WHERE "is_minor" = true;
