CREATE TABLE IF NOT EXISTS public.support_customer (
  business_id uuid NOT NULL CONSTRAINT support_customer_business_id_business_id_fk REFERENCES public.business(id) ON DELETE CASCADE,
  user_id uuid NOT NULL CONSTRAINT support_customer_user_id_user_id_fk REFERENCES public."user"(id) ON DELETE CASCADE,
  stripe_customer_id text NOT NULL CONSTRAINT support_customer_stripe_customer_id_unique UNIQUE,
  CONSTRAINT support_customer_business_id_user_id_pk PRIMARY KEY (business_id, user_id)
);
--> statement-breakpoint
ALTER TABLE public.support_customer ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.support_customer FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS tenant_isolation ON public.support_customer;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON public.support_customer
  USING (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid)
  WITH CHECK (business_id = nullif(current_setting('app.current_business_id', true), '')::uuid);
