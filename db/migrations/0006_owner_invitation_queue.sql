-- pg-boss 12.33.0, schema 42; queue creation belongs to migrations, never the runtime worker.
SELECT pgboss.create_queue('auth-owner-invitation', '{"policy":"standard","retryLimit":3,"retryDelay":30,"retryBackoff":true,"retryDelayMax":300,"expireInSeconds":120,"retentionSeconds":86400,"deleteAfterSeconds":3600,"partition":false,"notify":false}'::jsonb);
