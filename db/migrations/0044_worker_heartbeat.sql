-- Platform liveness for /api/health/worker (M27-WP1). No business_id and no
-- RLS: one row per worker process kind, holding only a timestamp.
CREATE TABLE IF NOT EXISTS "worker_heartbeat" (
	"name" varchar(32) PRIMARY KEY NOT NULL,
	"seen_at" timestamp with time zone DEFAULT now() NOT NULL
);
