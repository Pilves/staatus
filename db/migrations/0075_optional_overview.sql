ALTER TABLE public.business ADD COLUMN IF NOT EXISTS overview_enabled boolean NOT NULL DEFAULT false;
