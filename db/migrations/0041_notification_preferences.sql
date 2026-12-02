ALTER TABLE public."user" ADD COLUMN IF NOT EXISTS notification_preferences jsonb;
--> statement-breakpoint
ALTER TYPE scheduling.notification_channel ADD VALUE IF NOT EXISTS 'email';
--> statement-breakpoint
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pgboss.queue WHERE name='notification-email') THEN
  PERFORM pgboss.create_queue('notification-email', '{"policy":"standard","retryLimit":3,"retryDelay":30,"retryBackoff":true,"retryDelayMax":300,"expireInSeconds":120,"retentionSeconds":86400,"deleteAfterSeconds":3600,"partition":false,"notify":false}'::jsonb);
 END IF;
END $$;
