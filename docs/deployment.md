# Deployment (V1)

Single host, Docker Compose, published through **Tailscale Funnel**. No
Kubernetes, no inbound database or API ports.

```
 browser (anywhere)
        │  HTTPS  https://<host>.<tailnet>.ts.net
        ▼
 Tailscale Funnel        (host process; terminates TLS at the edge)
        │  http://127.0.0.1:8090
        ▼
 nginx  (compose: 127.0.0.1:8090 → :80)   nginx/prod.conf, loopback-only
        │  http://frontend:3000
        ▼
 Next.js 16 + BFF        (HttpOnly Secure wc_session cookie)
        │  http://api:8081        (private compose network)
        ▼
 FastAPI / uvicorn --proxy-headers        (no host port, no auto-migrate)
        │
        ▼
 PostgreSQL 18.7         (named volume, no host port; image pinned)
```

Files: `compose.prod.yml`, `nginx/prod.conf`, `.env.production.example`,
`.env.production.app.example`, `Dockerfile` (API), `frontend/Dockerfile`,
`scripts/create_first_admin.py`, `scripts/app_db_role.py`.

The stack is **isolated by name**: project `inventory-prod`, containers
`inventory-prod-*`, network `inventory-prod`, volumes `inventory-prod-*`. It
cannot adopt or replace the dev stack (`compose.yml`, project
`inventory-system`, container `inventory-postgres`) or the demo stack
(`compose.demo.yml`). Always pass `-f compose.prod.yml`, and never pass
`--remove-orphans` with another compose file.

The demo stack (`docs/demo-deployment.md`) uses the same topology on
`127.0.0.1:8080`. Both can run at once, but one Funnel can serve only one of
them on port 443.

## TLS termination

Funnel terminates TLS at the Tailscale edge and gives a valid certificate for
`<host>.<tailnet>.ts.net`. nginx and everything behind it speak plain HTTP on
the private network. The real-client-IP handling is the same as the demo's
(see "Security posture" in `docs/demo-deployment.md`): nginx trusts only the
Docker bridge hop, writes the vetted address to `X-Real-IP`, and the BFF
forwards only that to FastAPI.

A custom domain later: point Funnel at the same `127.0.0.1:8090`, or put a TLS
proxy (certbot) in front of nginx as described at the end of
`docs/demo-deployment.md`. Either way set `CORS_ORIGINS` to the new origin.

## Who can reach it

Funnel opens the sign-in page to the whole Internet. When only chosen people
need it, use Tailscale **Serve** instead: same address form, same nginx port,
but only devices in the tailnet, or people the machine is shared with, can
connect.

```
tailscale serve reset
tailscale serve --bg http://127.0.0.1:8090
tailscale serve status        # must not say "Funnel on"
```

`serve reset` removes the Funnel entry too. Limit shared users to `tcp:443` in
the tailnet policy (`autogroup:shared`), or they can try every port of the
host. LINE webhooks and document links sent to customers need a public
address, so they do not work behind Serve.

Protections that apply either way:

- Sign-in: 5 attempts per 5 minutes per client address
  (`AUTH_RATE_LIMIT_*`), and 10 failures per 15 minutes per username from any
  address (`ACCOUNT_LOGIN_*`). An address that signed in to the account in the
  last 30 days is not held back by the second limit, so a stranger cannot lock
  its owner out. Both counters live in memory: restarting `api` clears them.
- Refused sign-ins of real accounts are in the audit log (`LOGIN_FAILED`,
  `LOGIN_LIMIT_REACHED`) with the client address.
- Containers run with `no-new-privileges`; all but `db` drop every capability
  they do not need. nginx is pinned to a patch release: when
  <https://nginx.org/en/security_advisories.html> lists a newer fix, raise it
  in the three compose files and `tests.yml` together.

## Configuration

`.env.production` (git-ignored, `chmod 600` / readable only by your user):

- `ENV=production` — turns on the config safety gate.
- `SECRET_KEY` — random, ≥ 32 chars, not a placeholder. The app **refuses to
  start** otherwise.
- `CORS_ORIGINS=https://<host>.<tailnet>.ts.net` — explicit `https://`
  origin. No `*`. (The browser only talks to the Next BFF, same-origin, but the
  gate still requires one real origin.)
- `DATABASE_URL`, `DB_*`, `POSTGRES_*` — host `db`, never `localhost`. These
  are the **migrator** credentials. The postgres image makes `POSTGRES_USER`
  a superuser that owns the schema; only `db` and the one-shot `migrate`
  service use it.

`.env.production.app` (git-ignored, `chmod 600`, template
`.env.production.app.example`) holds the API's **runtime** credentials:
`DB_USER`, `DB_PASSWORD`, `DATABASE_URL` for the role `inventory_app`. The
`api` service loads it after `.env.production`, so these values win there.
That role can read and write rows but is not a superuser, owns nothing, cannot
change the schema and cannot write `alembic_version` (P10 finding F2).
`scripts/app_db_role.py provision` creates it; `check` proves it.
- `DOCS_ENABLED=1` only if you want `/docs` (it is not reachable from the
  Internet anyway: nginx never proxies FastAPI).
- Optional: `LOG_LEVEL`, `MAX_UPLOAD_BYTES`, `ACCESS_TOKEN_EXPIRE_MINUTES`,
  DB pool knobs (`DB_POOL_SIZE`, …). Leave `TRUSTED_PROXY_COUNT` at `0`.

## Images

Both images must be **pinned**:

```
API_IMAGE=ghcr.io/<owner>/inventory-management-system:vX.Y.Z            # or :<git-sha>
FRONTEND_IMAGE=ghcr.io/<owner>/inventory-management-system-frontend:vX.Y.Z
```

`compose.prod.yml` fails fast if either is unset and never uses `:latest`.

Pushing a `vX.Y.Z` git tag runs the **Publish images** job in
`.github/workflows/tests.yml` after the full test job passes. It pushes both
images with two immutable tags, `:<git-sha>` and `:vX.Y.Z`; those are the
rollback anchors. Nothing is published from branches or pull requests.

New GHCR packages start **private**. Either log in on the host
(`docker login ghcr.io` with a token that has `read:packages`) or make the two
packages public in GitHub → Packages.

To run without GHCR, build the same images locally from the tagged commit:

```bash
docker build -t inventory-api:vX.Y.Z .
docker build -t inventory-frontend:vX.Y.Z frontend/
```

## First deploy (fresh database)

Run from the repository checkout at the release tag, with `API_IMAGE` and
`FRONTEND_IMAGE` set in your shell (or in a git-ignored `.env` next to the
compose file).

1. `cp .env.production.example .env.production`, fill every `CHANGE_ME`.
2. `docker compose -f compose.prod.yml config --quiet` — no output means valid.
3. Start PostgreSQL:
   ```bash
   docker compose -f compose.prod.yml up -d db
   docker compose -f compose.prod.yml ps        # wait for db "healthy"
   ```
4. Migrate (one-shot):
   ```bash
   docker compose -f compose.prod.yml --profile migrate run --rm migrate
   ```
5. Create the API's runtime role (one-shot; idempotent). Generate a password
   (≥ 16 chars), put it in `.env.production.app` (both `DB_PASSWORD` and the
   `DATABASE_URL`), then:
   ```bash
   read -rs APP_DB_PASSWORD && export APP_DB_PASSWORD   # PowerShell: $env:APP_DB_PASSWORD = Read-Host
   docker compose -f compose.prod.yml --profile migrate run --rm \
     -e APP_DB_PASSWORD migrate python scripts/app_db_role.py provision
   ```
   Expect `OK  role inventory_app created; ...`. Clear the variable afterwards.
6. Create the first administrator (one-shot; refuses if any user exists):
   ```bash
   read -rs ADMIN_PASSWORD && export ADMIN_PASSWORD     # PowerShell: $env:ADMIN_PASSWORD = Read-Host
   docker compose -f compose.prod.yml run --rm --no-deps \
     -e ADMIN_USERNAME=<name> -e ADMIN_PASSWORD api python scripts/create_first_admin.py
   ```
   The password needs at least 12 characters. Clear it afterwards
   (`unset ADMIN_PASSWORD`). Create every other user from the app.
7. Start everything:
   ```bash
   docker compose -f compose.prod.yml up -d
   docker compose -f compose.prod.yml ps        # all "healthy"
   ```
8. Readiness:
   ```bash
   docker compose -f compose.prod.yml exec api \
     python -c "import urllib.request,json; print(json.load(urllib.request.urlopen('http://127.0.0.1:8081/ready')))"
   ```
   Expect `{'status': 'ready', ...}`. Then prove the API is not the superuser:
   `docker compose -f compose.prod.yml exec api python scripts/app_db_role.py check`
   → `OK  API connects as inventory_app ...`.
9. Local check: open `http://127.0.0.1:8090/login`, log in as the admin, and
   click through the main screens. In dev-tools → Network, every request is
   same-origin (`/api/auth/*`, `/api/bff/*`), never `:8081`.
10. Publish through Funnel:
   ```bash
   tailscale funnel status          # Funnel must be allowed for this node
   tailscale funnel --bg 8090
   ```
   Open `https://<host>.<tailnet>.ts.net/login` from a phone on cellular data
   and log in. To stop serving: `tailscale funnel --https=443 off`.

## Upgrade procedure

The API container **does not run migrations**. Migrations are a separate,
gated step.

1. **Freeze & build** — `git` clean on `main`; tag `vX.Y.Z`; CI's **Publish
   images** job pushes both images. Full test suite + migration suites green.
2. **Backup** — see "Backups" below; verify with `pg_restore --list`; copy the
   dump off-box. Record filename + size + sha256.
3. **Preflight** — run the relevant read-only preflight, if the release has
   one; abort on any finding.
4. **Pause writers**: `docker compose -f compose.prod.yml stop frontend api`.
5. **Migrate (one-shot)** with the NEW `API_IMAGE`:
   ```bash
   docker compose -f compose.prod.yml --profile migrate run --rm migrate
   ```
   Then refresh the runtime role's grants (idempotent; default privileges
   already cover new tables, this also covers anything created another way):
   `docker compose -f compose.prod.yml --profile migrate run --rm -e APP_DB_PASSWORD migrate python scripts/app_db_role.py provision`
6. **Deploy** the pinned images:
   ```bash
   docker compose -f compose.prod.yml up -d
   ```
   nginx looks up `frontend` through Docker DNS on each request (cached for
   10 s), so recreating the frontend container needs no nginx restart.
   nginx reads `nginx/prod.conf` only when it starts: after a release that
   changes that file, run `docker compose -f compose.prod.yml restart nginx`
   once. (Before this fix nginx kept the frontend's old IP and served 502 on
   every page until restarted — prod incident 2026-11-26.)
7. **Readiness** — check the site through nginx too
   (`curl -s -o /dev/null -w "%{http_code}" http://127.0.0.1:8090/login` → 200;
   502 means nginx cannot reach the frontend). Then as in first-deploy step 8; `migration` must equal the
   expected head, and `scripts/app_db_role.py check` prints `OK`.
8. **Smoke test** (read-only, from inside the API container):
   ```bash
   docker compose -f compose.prod.yml exec \
     -e SMOKE_BASE_URL=http://127.0.0.1:8081 -e SMOKE_USERNAME=<admin> -e SMOKE_PASSWORD \
     api python scripts/smoke.py
   ```
9. **Log check** — `docker compose -f compose.prod.yml logs --since 10m api`:
   no `CRITICAL` / `UNHANDLED_EXCEPTION` / `migration_mismatch`.
10. Watch the logs (or `/metrics`) for 30–60 min.

## PostgreSQL version

`compose.prod.yml` pins the database image to a minor version (`postgres:18.7`).
With the floating `postgres:18` tag, a `pull` before a release downloaded a
newer minor and a plain `up -d` would have recreated and restarted the database
unplanned. Change the pin only in a reviewed PR, and upgrade in a planned window,
on UAT first (Owner rule: every change goes to UAT before production).

CI's service containers use the floating `postgres:18` on purpose, so the test
suite meets new minor releases before production does.

### Minor upgrade (same major, e.g. 18.4 → 18.7)

Minor releases keep the on-disk format: no dump/restore and no `pg_upgrade`.
Release notes can still ask for follow-up steps; for 18.4 → 18.7 (18.5 was
never released) they were checked on 2026-12-19:

* 18.6: three security fixes needing action only for custom logical decoding
  output plugins, `pgcrypto` PGP data or psql scripts with a failing
  `COPY … FROM STDIN` (none used here); `REINDEX` advice for GIN, `btree_gist`
  and `ltree` indexes.
* 18.7: `REINDEX` advice for `bpchar` btree, GIN, TOAST and `pg_trgm` GiST
  indexes; take a new full backup afterwards.

This schema uses only btree indexes on standard types, so nothing needs a
`REINDEX`; step 3 proves it on the live database.

Run each step against **one** stack (`compose.uat.yml` on UAT, then
`compose.prod.yml` on production), with the same project name and env-file
flags as every other deploy:

1. **Backup** (see *Backups* below) and validate it with `pg_restore --list`.
   Keep it until the upgrade has run for a week.
2. **Record** the current version and the db container's start time (the
   single quotes make the variables expand inside the container, in bash and
   PowerShell alike):
   ```bash
   docker compose -f compose.prod.yml exec -T db sh -c \
     'psql -U $POSTGRES_USER -d $POSTGRES_DB -At -c "SELECT version()"'
   docker inspect -f '{{.State.StartedAt}}' inventory-prod-postgres
   ```
3. **Pre-check (read-only):** `scripts/pg_reindex_precheck.sql` lists the
   indexes the release notes name. Expect no rows:
   ```bash
   docker compose -f compose.prod.yml exec -T db sh -c \
     'psql -U $POSTGRES_USER -d $POSTGRES_DB -At -v ON_ERROR_STOP=1' < scripts/pg_reindex_precheck.sql
   ```
   PowerShell has no `<`: pipe it instead,
   `Get-Content scripts\pg_reindex_precheck.sql | docker compose -f compose.prod.yml exec -T db sh -c 'psql -U $POSTGRES_USER -d $POSTGRES_DB -At -v ON_ERROR_STOP=1'`.
   Any row: plan `REINDEX INDEX CONCURRENTLY <name>` for it after step 6.
4. **Stop the app** so nothing writes during the restart:
   `docker compose -f compose.prod.yml stop api frontend`.
5. **Change the image** line in the stack's compose file (production: merge
   the PR and update the checkout), then pull it:
   `docker compose -f compose.prod.yml pull db`.
6. **Recreate only the database** on the same volume:
   `docker compose -f compose.prod.yml up -d --no-deps db`, wait for it to be
   healthy, then check `SELECT version()` shows the new minor.
7. **Start the app**: `docker compose -f compose.prod.yml up -d --no-deps api frontend`,
   restart nginx, and check `/ready` (`"database": "ok"`, migration unchanged)
   and the smoke test.
8. **New backup** right away (18.7 advice), and let the nightly job continue.

**Rollback:** stop `api frontend`, set the image line back to the old minor,
`up -d --no-deps db`, start the app. If the database does not start on the old
binaries, restore the step 1 dump (then `scripts/app_db_role.py provision`).

## Backups

PostgreSQL has no host port, so the dump runs inside the `db` container and is
copied out:

```bash
docker compose -f compose.prod.yml exec -T db sh -c \
  'pg_dump -Fc -Z6 --no-owner --no-privileges -U "$POSTGRES_USER" -d "$POSTGRES_DB" -f /tmp/inventory.dump'
docker cp inventory-prod-postgres:/tmp/inventory.dump ./inventory_$(date -u +%Y%m%dT%H%M%SZ).dump
docker compose -f compose.prod.yml exec -T db rm /tmp/inventory.dump
```

Keep the dump on an encrypted disk (BitLocker / FileVault) and copy it
off-box. Product images live in the `inventory-prod-uploads` volume; back that
up too (see `docs/runbook-backup-restore.md`). Validate a dump by restoring it
into a scratch database with `scripts/restore.sh`.

Dumps are taken with `--no-privileges`, so a restore brings back no grants.
After restoring into the production database, run
`scripts/app_db_role.py provision` again (as above) before starting the API,
or the API will get `permission denied`.

## Switching an existing deployment to the runtime role

For a stack that was deployed before `.env.production.app` existed (the API
then connected as the superuser):

1. Back up (see "Backups").
2. Create `.env.production.app` from the template with a new password.
3. Provision the role (first-deploy step 5).
4. `docker compose -f compose.prod.yml up -d api` — compose recreates only the
   API with the new credentials. Then readiness, `scripts/app_db_role.py check`,
   and `scripts/smoke.py`.

Rollback: the `api` service always loads `.env.production.app`, so put the
migrator's three values from `.env.production` into it and run `up -d api`
again. The role can stay; unused, it is harmless.

## Rollback decision

See `runbook-incident.md`. Short version:

- App-only regression, no migration this release → redeploy the previous
  `:vX.Y-1` images.
- Migration this release with a safe guarded downgrade and no real data
  written → previous images + `alembic downgrade <prev head>`.
- Otherwise (guarded downgrade refuses, or data integrity in doubt) →
  **restore from the pre-deploy backup**.

## ⚠️ Credential rotation (required before first production deploy)

A database password was committed to git history in the original
`scripts/backup_db.ps1` (since removed). Use a **new** password in
`.env.production` (and in any environment that reused the old one). Git history
is intentionally not rewritten here.
