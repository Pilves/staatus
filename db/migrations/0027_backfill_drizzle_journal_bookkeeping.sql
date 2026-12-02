-- Backfill drizzle.__drizzle_migrations for 0011/0012/0016/0017/0018 (M6-WP10).
--
-- drizzle's migrator skipped these five journal entries because their `when`
-- timestamps were lower than entries already recorded in production (0009/0014
-- for 0011/0012; 0019 for 0016/0017/0018). Their DDL was repaired via 0019
-- and 0023, but the bookkeeping rows were never written. The WP10 schema-verify
-- step (PR #119/120) fails the deploy on any gap of this shape.
--
-- hash = sha256sum of each SQL file (drizzle-kit's own format, verified against
-- rows already in drizzle.__drizzle_migrations for 0000–0026).
-- created_at = the `when` field from db/migrations/meta/_journal.json.
--
-- Idempotent: ON CONFLICT (id) does not apply (id is serial); guard is the
-- unique (hash) — drizzle enforces uniqueness in application logic, not a DB
-- constraint, so we use NOT EXISTS on hash + created_at together.

INSERT INTO drizzle.__drizzle_migrations (hash, created_at)
SELECT hash, created_at FROM (VALUES
  ('a75a85fb030b78a740549aaedb6a6cdac1cb2e0eca837e3be7021fbf34a4e871'::text, 1789810166740::bigint),
  ('e0e92c81f3dd7e5535f55aa41ae01f224494e80e59852b1f8bac5f5e19567a38'::text, 1789811232163::bigint),
  ('c6ae87ac856a18e2a9afe9cfe2eb6c2b0f4288418a526e90640fe2eed2d0d51f'::text, 1789860000000::bigint),
  ('e114e8b5ba7e9061ae8d1bd5d23f7a044dc2625728eff576fc0b667c5c554225'::text, 1789870000000::bigint),
  ('9c7a07ba4623a2fcecaed19b3883b79b68e2605ec0af022398cace4991f65495'::text, 1789871000000::bigint)
) AS v(hash, created_at)
WHERE NOT EXISTS (
  SELECT 1 FROM drizzle.__drizzle_migrations m
  WHERE m.hash = v.hash AND m.created_at = v.created_at
);
