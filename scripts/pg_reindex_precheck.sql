-- Read-only pre-check before a PostgreSQL minor upgrade (docs/deployment.md
-- "Minor upgrade"). Lists the app's indexes that the 18.6 / 18.7 release notes
-- ask to REINDEX after the upgrade: any non-btree index (GIN, GiST, ...) and any
-- btree index on a bpchar (char(n)) column. Expected result: no rows.
--
-- Scope is the schemas on the search_path (production: public), so the test
-- suite can run the same file against its own schema.
SELECT n.nspname AS schema_name, c.relname AS index_name, am.amname AS access_method
FROM pg_index i
JOIN pg_class c ON c.oid = i.indexrelid
JOIN pg_am am ON am.oid = c.relam
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = ANY (current_schemas(false))
  AND (am.amname <> 'btree'
       OR EXISTS (SELECT 1 FROM pg_attribute a
                  WHERE a.attrelid = i.indrelid
                    AND a.attnum = ANY (i.indkey)
                    AND a.atttypid = 'bpchar'::regtype))
ORDER BY 1, 2;
