-- M57-WP2. Registers the Tasks module id (docs/specifications/tasks.md §3d.1).
--
-- drizzle-kit migrate runs every pending migration in ONE transaction, and
-- PostgreSQL lets `ADD VALUE` run inside a transaction only while nothing in
-- that transaction uses the new label (0016, 0025). So this file holds the
-- value alone, and neither 0095 nor anything else in the same run may write or
-- compare 'tasks' as a module_name.
ALTER TYPE "public"."module_name" ADD VALUE IF NOT EXISTS 'tasks';
