-- Billing is shared platform infrastructure. Existing enabled modules keep an
-- explicit complimentary grant; future toggle changes never create a grant.
ALTER TABLE public.business ADD COLUMN IF NOT EXISTS stripe_customer_id text;
--> statement-breakpoint
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.business'::regclass AND conname = 'business_stripe_customer_id_unique') THEN
  ALTER TABLE public.business ADD CONSTRAINT business_stripe_customer_id_unique UNIQUE (stripe_customer_id);
 END IF;
END $$;
--> statement-breakpoint
DO $$ DECLARE tenant record; BEGIN
 IF to_regclass('public.module_entitlement') IS NULL THEN
 CREATE TABLE public.module_entitlement (
 business_id uuid NOT NULL CONSTRAINT module_entitlement_business_id_business_id_fk REFERENCES public.business(id) ON DELETE CASCADE,
 module_name public.module_name NOT NULL,
 source text NOT NULL CONSTRAINT module_entitlement_source_ck CHECK (source IN ('grandfathered', 'stripe')),
 valid_until timestamptz,
 CONSTRAINT module_entitlement_business_id_module_name_pk PRIMARY KEY (business_id, module_name),
 CONSTRAINT module_entitlement_expiry_ck CHECK (source = 'grandfathered' OR valid_until IS NOT NULL)
);
 FOR tenant IN SELECT id FROM public.business LOOP
  PERFORM set_config('app.current_business_id', tenant.id::text, true);
  INSERT INTO public.module_entitlement (business_id, module_name, source)
    SELECT business_id, module_name, 'grandfathered' FROM public.business_modules
    WHERE business_id = tenant.id ON CONFLICT DO NOTHING;
 END LOOP;
 PERFORM set_config('app.current_business_id', '', true);
 END IF;
END $$;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS public.billing_subscription (
 business_id uuid NOT NULL CONSTRAINT billing_subscription_business_id_business_id_fk REFERENCES public.business(id) ON DELETE CASCADE,
 module_name public.module_name NOT NULL,
 stripe_subscription_id text NOT NULL CONSTRAINT billing_subscription_stripe_subscription_id_unique UNIQUE,
 status text NOT NULL,
 cancel_at_period_end boolean NOT NULL DEFAULT false,
 paid_through timestamptz,
 grace_until timestamptz,
 updated_at timestamptz NOT NULL DEFAULT now(),
 CONSTRAINT billing_subscription_business_id_module_name_pk PRIMARY KEY (business_id, module_name)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS public.billing_event (
 event_id text PRIMARY KEY,
 business_id uuid NOT NULL CONSTRAINT billing_event_business_id_business_id_fk REFERENCES public.business(id) ON DELETE CASCADE,
 processed_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
ALTER TABLE public.module_entitlement ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.module_entitlement FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS tenant_isolation ON public.module_entitlement;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON public.module_entitlement
 USING (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid)
 WITH CHECK (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE public.billing_subscription ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.billing_subscription FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS tenant_isolation ON public.billing_subscription;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON public.billing_subscription
 USING (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid)
 WITH CHECK (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE public.billing_event ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.billing_event FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS tenant_isolation ON public.billing_event;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON public.billing_event
 USING (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid)
 WITH CHECK (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid);
--> statement-breakpoint
