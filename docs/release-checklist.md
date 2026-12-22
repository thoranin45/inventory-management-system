# Release checklist

## Pre-flight (CI / local)

- [ ] `git status` clean; on `main`; release commit tagged `vX.Y.Z`.
- [ ] `python -m pytest -q` — full suite green.
- [ ] Migration suites green:
      `pytest -q tests/test_migrations.py tests/test_phase5_migrations.py tests/test_phase6_migrations.py tests/test_phase8_migrations.py tests/test_phase9_migration.py`
- [ ] `python -m compileall app tests scripts`.
- [ ] `python -c "from app.main import app"` OK.
- [ ] CI step "Dependency vulnerability audit" green (it gates the build).
      Review every `--ignore-vuln` exception before a release. Current list:
      - `CVE-2026-137940` (pillow 13.0.0, added 2026-12-22, Owner approved):
        crash in `PIL.ImageMath`, which the app never loads; no fixed release
        existed. Upgrade Pillow and remove the exception once one does.
      `passlib==1.7.4` is unmaintained (migrate off later; no advisory today).
- [ ] CI job **Publish images** green on the `vX.Y.Z` tag: API and
      frontend images pushed as `…:vX.Y.Z` **and** `…:<sha>` (no `:latest`).
- [ ] `docker compose -f compose.yml config` and
      `API_IMAGE=… FRONTEND_IMAGE=… docker compose -f compose.prod.yml config`
      both valid (CI checks the prod file and `nginx -t` on `nginx/prod.conf`).
- [ ] `compose.prod.yml`: `api` service has no `alembic upgrade`; images are
      `${API_IMAGE}` / `${FRONTEND_IMAGE}`; only nginx publishes a port, on
      `127.0.0.1:8090`; names are `inventory-prod-*`.
- [ ] `.env.production.app` present on host, `chmod 600`, with the
      `inventory_app` credentials (not `POSTGRES_USER`).
- [ ] `.env.production` present on host, `chmod 600`, `ENV=production`,
      strong `SECRET_KEY` (≥32, not placeholder), `CORS_ORIGINS` = the real
      `https://<host>.<tailnet>.ts.net` origin.
- [ ] Frontend CI job **Frontend checks** green on the release commit:
      `npm ci`, `npm run typecheck`, `npm run lint`, `npm test`,
      `npm run build` (locally: `npm run check` in `frontend/`, Node 24).
- [ ] E2E job **Playwright smoke (E2E)** green on the release commit
      (`.github/workflows/e2e.yml`; fresh database; see
      `frontend/e2e/smoke/README.md`). Not a required check yet, so look at it.
- [ ] `main` branch protection requires `Frontend checks` and
      `Pytest on Python 3.12`; no `[skip ci]` commits on the release PR.
- [ ] Live contract tests are only ever run with `npm run test:live` against a
      disposable backend accepted by `frontend/src/test/live-guard.ts`,
      never against development, demo or production.

## Deploy window

- [ ] **Backup**: `scripts/backup.sh` → `pg_restore --list` OK → encrypt →
      copy off-box. Record filename + size + sha256.
- [ ] **Preflight**: relevant `scripts/check_phaseN_preflight.py` with its
      explicit `*_PREFLIGHT_DATABASE_URL` → zero findings.
- [ ] **Timestamp provenance (Phase 14C)**: understand what `ea1a00000004` does.
      - It adds `inventory_movements.recorded_at_utc` (TIMESTAMPTZ) in two
        steps: no default first, then `DEFAULT now()`. Every pre-migration
        row therefore stays NULL, i.e. `timestamp_verified=false`.
      - Every new movement is stamped by the database itself; nothing in
        configuration can mark a row verified.
      - Unverified history has `occurred_at=null`. Business-day filters
        include those rows conservatively (up to 14 h past either edge of the
        range) and flag them.
      - Optional evidence for those historical windows: run
        `scripts/check_inventory_consistency.py` with
        `INVENTORY_DIAGNOSTIC_NAIVE_TIMEZONE` set to the zone you expect.
        Its `timestamp_provenance` / `UNANCHORED` findings are diagnostic
        evidence about the historical windows only — never per-row proof, and
        they do not change what the API reports.
- [ ] **Trusted writers for `recorded_at_utc` (Phase 14C)**: the column is
      authoritative only for trusted database writers.
      - `DEFAULT now()` can be bypassed by a direct SQL writer that supplies
        a value or an explicit NULL, or UPDATEs it later. No API exposes a
        setter, and app code never assigns it.
      - The API connects as `inventory_app` (`.env.production.app`), never
        as the superuser `POSTGRES_USER` (P10 finding F2). Prove it with
        `docker compose -f compose.prod.yml exec api python scripts/app_db_role.py check` → `OK`.
      - Before release, list who can write the table. The API's own DB role
        should be the only non-superuser writer:
        `SELECT grantee, privilege_type FROM information_schema.role_table_grants
        WHERE table_name = 'inventory_movements' AND privilege_type IN ('INSERT', 'UPDATE');`
      - Inventory every external writer — ad-hoc psql, import or seed
        scripts, BI or ETL jobs. Revoke INSERT/UPDATE from any role that is
        not the API, or document an approved exception.
      - Ledger ordering with `order_mode=chronological` puts verified rows
        first (by `recorded_at_utc`), then unverified history (by stored
        `created_at`), in both directions.
- [ ] Announce maintenance; stop `api` if tables are large.
- [ ] **Migrate (one-shot)**:
      `docker compose -f compose.prod.yml --profile migrate run --rm migrate`.
- [ ] `python scripts/db_revision_check.py` → `OK` (expected head).
- [ ] **Deploy**: `API_IMAGE=…:vX.Y.Z FRONTEND_IMAGE=…:vX.Y.Z docker compose -f compose.prod.yml up -d`.
- [ ] **Readiness**: `GET /ready` → `{"status":"ready", migration == expected}`.
- [ ] **Smoke**: `python scripts/smoke.py` — all checks pass. No inventory
      mutated.
- [ ] **Logs**: no `CRITICAL` / `UNHANDLED_EXCEPTION` / `migration_mismatch`
      in the last few minutes; HTTP 5xx rate < 1%.
- [ ] Resume traffic.

## Post-deploy

- [ ] Watch `/metrics` (or JSON logs) 30–60 min: request rate, 5xx count,
      p95 latency, DB pool `checked_out` vs size.
- [ ] **Rollback decision point** — see `runbook-incident.md`.
- [ ] Update the ops log: version, migration revision, backup id, anomalies.

## First production deploy only

- [ ] **Rotate the PostgreSQL password** — the old value was committed to git
      history (`scripts/backup_db.ps1`, since removed).
- [ ] Create the first administrator with `scripts/create_first_admin.py`
      (see `docs/deployment.md`, "First deploy").
- [ ] `tailscale funnel --bg 8090`; log in at
      `https://<host>.<tailnet>.ts.net/login` from a device off the LAN.
