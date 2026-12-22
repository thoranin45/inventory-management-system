-- Give the API role the same rights in the sample copy as scripts/app_db_role.py
-- provision gives, without touching its password. Run as the owner of the tables.
DO $$
BEGIN
  IF current_database() NOT LIKE '%sample%' THEN
    RAISE EXCEPTION 'refused: % is not a sample database', current_database();
  END IF;
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO inventory_app', current_database());
END $$;
GRANT USAGE ON SCHEMA public TO inventory_app;
REVOKE CREATE ON SCHEMA public FROM inventory_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO inventory_app;
GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO inventory_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO inventory_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO inventory_app;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.alembic_version FROM inventory_app;
