-- Empty every table of the sample copy except accounts, company page and storage places.
-- Refuses to run in a database whose name does not contain "sample".
DO $$
DECLARE names text;
BEGIN
  IF current_database() NOT LIKE '%sample%' THEN
    RAISE EXCEPTION 'refused: % is not a sample database', current_database();
  END IF;
  SELECT string_agg(format('%I', tablename), ', ') INTO names FROM pg_tables
   WHERE schemaname = 'public' AND tablename NOT IN
     ('alembic_version', 'users', 'company_profile', 'company_logo', 'warehouses', 'warehouse_locations');
  EXECUTE 'TRUNCATE ' || names || ' RESTART IDENTITY';
  UPDATE warehouses SET warehouse_name = 'คลังสาขา (ตัวอย่าง)' WHERE warehouse_code = 'WEST';
END $$;
