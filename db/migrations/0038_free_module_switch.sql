-- The platform admin's module switch is now a complimentary grant (ADR 0022,
-- M19-WP1): a `business_modules` row means the module is free for that
-- business, and a module without one is bought through Stripe. From here on
-- `module_entitlement` holds Stripe grants only.
--
-- Fold the M13 grandfathered grants (0032) into the switch, preserving
-- existing free access: a switch row without a grandfathered grant meant
-- "eligible to buy" and is dropped (still purchasable, still unpaid); a switch
-- row with one meant "included" and stays. Then the grandfathered rows go and
-- the source check is tightened so the value cannot come back.
--
-- Both tables force RLS, so the loop sets the tenant GUC per business the way
-- 0032 did. Idempotent (ADR 0013): the fold runs only while the check still
-- admits 'grandfathered'; a second run finds the tightened constraint and stops.
DO $$ DECLARE tenant record; BEGIN
 IF EXISTS (SELECT 1 FROM pg_constraint
            WHERE conrelid = 'public.module_entitlement'::regclass
              AND conname = 'module_entitlement_source_ck'
              AND pg_get_constraintdef(oid) LIKE '%grandfathered%') THEN
  FOR tenant IN SELECT id FROM public.business LOOP
   PERFORM set_config('app.current_business_id', tenant.id::text, true);
   DELETE FROM public.business_modules bm
    WHERE bm.business_id = tenant.id
      AND NOT EXISTS (SELECT 1 FROM public.module_entitlement e
                      WHERE e.business_id = bm.business_id
                        AND e.module_name = bm.module_name
                        AND e.source = 'grandfathered');
   DELETE FROM public.module_entitlement
    WHERE business_id = tenant.id AND source = 'grandfathered';
  END LOOP;
  PERFORM set_config('app.current_business_id', '', true);
  ALTER TABLE public.module_entitlement DROP CONSTRAINT module_entitlement_source_ck;
  ALTER TABLE public.module_entitlement
   ADD CONSTRAINT module_entitlement_source_ck CHECK (source = 'stripe');
 END IF;
END $$;
--> statement-breakpoint
