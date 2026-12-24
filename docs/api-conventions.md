# API conventions (V1)

All endpoints are under `/api/v1`. `/health`, `/ready` and `/metrics` live at
the root.

## Authentication

- Obtain a token: `POST /api/v1/auth/token` (OAuth2 password form, used by the
  Swagger **Authorize** button) or `POST /api/v1/auth/login` (JSON body).
- Send it as `Authorization: Bearer <token>` on every other request.
- Tokens are JWT, `HS256`, with `iat`, `exp` and `tv` (the user's
  `token_version`). Default lifetime is **720 minutes (12h)**, configurable
  via `ACCESS_TOKEN_EXPIRE_MINUTES`.
- There are no refresh tokens in V1. Re-authenticate when a token expires.
- **Current user:** `GET /api/v1/auth/me` →
  `{ id, username, role, is_active, must_change_password }`.
  Use this to bootstrap the frontend session and drive role-based UI.
- Authorization reloads the database user on every request. Disabling an
  account (`users.is_active = false`) or changing its role takes effect
  immediately, including for tokens already issued.
- Roles: `ADMIN` (full), `WAREHOUSE` (operational), `CASHIER` (only
  `/api/v1/counter-sales`, see [counter-sales.md](counter-sales.md)). A disabled or
  unknown-role account gets `403`.

### Passwords and sessions

- **Change your own password:** `POST /api/v1/auth/change-password`
  `{ current_password, new_password }` → a new token, like login. A wrong
  current password is `400` (never `401`, which clients read as an expired
  session). Throttled like login (5 / 5 min / IP) in a bucket of its own.
- **Password rules** (`app/core/password_policy.py`), applied whenever a
  password is set, never at sign-in: at least 10 characters, at most 72
  UTF-8 bytes (the bcrypt limit), not the username. Policy failures are `422`
  with the rule in `message`.
- **Ending sessions:** a password change or reset, or a change of role or
  status, adds 1 to `users.token_version`. A token whose `tv` differs gets
  `401`. Tokens issued before `tv` existed count as version 0.
- **Temporary passwords:** when an admin creates a user or resets a password,
  `must_change_password` is set by default. Until the user changes it, every
  route except `GET /auth/me` and `POST /auth/change-password` answers
  `403 "Password change required"`.
- **User management (Admin only, audit-logged):** `GET /api/v1/users`,
  `POST /api/v1/users` `{ username, password, role, must_change_password? }`,
  `PATCH /api/v1/users/{id}` `{ role?, is_active? }` and
  `POST /api/v1/users/{id}/reset-password` `{ new_password, must_change_password? }`.
  New usernames are 3–50 characters of `a-z 0-9 . _ -`, stored lowercase.
  Admins can't change their own role or status or reset their own password
  here (`409`); changes run under row locks, so one active admin always
  remains.
- **Break-glass** when no admin can sign in:
  `docker compose -f compose.prod.yml exec api python scripts/set_password.py --username <name>`
  (prompts twice, never prints the password; `--activate` also re-enables the
  account).

## Error envelope

Every non-2xx response (including validation and unexpected errors) is:

```json
{
  "success": false,
  "message": "human readable summary",
  "errors": [{ "field": "quantity", "message": "...", "error_type": "..." }],
  "request_id": "0f9c1a2b3c4d5e6f0f9c1a2b3c4d5e6f"
}
```

- `422` — request validation; `errors[]` has one entry per bad field.
- `400 / 404 / 409` — typed business errors; `message` is safe to show.
- `429` — rate limited; a `Retry-After` header (seconds) is included.
- `500` — unexpected. `message` is always generic (`"Internal server error"`);
  no stack trace, SQL, or connection detail is ever returned. Correlate with
  server logs via `request_id`.

## Request IDs

- Every response carries `X-Request-ID`.
- If the caller sends a sane `X-Request-ID` (8–128 chars, `[A-Za-z0-9_.-]`), it
  is preserved end to end; otherwise the server generates one.
- On errors, the same id appears in the response body (`request_id`) and in the
  server access/error logs.

## Pagination

List endpoints accept `page` (>= 1) and `page_size` (>= 1) and return:

```json
{
  "success": true,
  "message": "...",
  "data": {
    "items": [ ... ],
    "pagination": { "page": 1, "page_size": 20, "total_items": 137, "total_pages": 7 }
  }
}
```

Some list endpoints also accept `search=` and `sort=` (see the endpoint's
OpenAPI entry).

## Quantities and money are fixed-scale strings

To avoid float drift, quantity and money fields are serialised as
**strings at a fixed scale**, not numbers:

- quantities: 3 decimal places, e.g. `"2.000"`, `"10.500"`
- money / amounts: 2 decimal places, e.g. `"6.00"`, `"1250.00"`

Send them the same way (string or number both accepted on input); always
render the string you receive rather than re-formatting a parsed float.

## Idempotency-Key

Receiving operations that must not double-apply accept an `Idempotency-Key`
header:

- `POST /api/v1/purchase-orders/{id}/receive`
- `POST /api/v1/inventory-transfers/{id}/receive`

Send a unique key (e.g. a UUID) per logical receipt. A retry with the **same**
key returns the original result without applying stock movements again. A
different key is treated as a new receipt.

## Lifecycles

- **Sales order:** `DRAFT → CONFIRMED → PICKING → PACKING → READY_TO_SHIP →
  SHIPPED` (`CANCELLED` from pre-ship states). Picking/packing can be driven by
  barcode via `POST .../scan-pick` and `.../scan-pack`. One worker at a time per
  order, and an optional `Idempotency-Key` per scan: see
  [picking-packing.md](picking-packing.md). Editing a draft, stock left to sell and delivery
  details: [sales-orders.md](sales-orders.md).
- **Purchase order:** `DRAFT → CONFIRMED → (PARTIALLY_RECEIVED)* → RECEIVED`
  (`CANCELLED` before full receipt). Receipts are idempotent (see above).
- **Inventory transfer:** `DRAFT → DISPATCHED → (PARTIALLY_RECEIVED)* →
  RECEIVED` (`CANCELLED` only while `DRAFT`). Stock in transit is held on a
  protected transit balance and is not operationally available.

## Health / readiness / metrics

- `GET /health` — liveness. No DB. Always 200 while the process runs.
- `GET /ready` — readiness. 200 only if the DB answers **and** its Alembic
  revision equals the revision this build expects. Otherwise `503` with
  `reason` = `db_unreachable` or `migration_mismatch`.
- `GET /api/v1/health/` — legacy alias, kept for existing clients.
- `GET /metrics` — Prometheus text, **admin only**. Low-cardinality counters
  (no per-path/per-id labels).

## CORS

Explicit origin allow-list (`CORS_ORIGINS`), `allow_credentials=true`, no
wildcard. Allowed methods and headers are configured
(`Authorization, Content-Type, Idempotency-Key, X-Request-ID`). `X-Request-ID`
is exposed to browser clients.

## Daily stock in and out

`GET /inventory-movements/daily?days=14&product_id=` (7 to 90 days, today
included, warehouse or admin) feeds the chart on the dashboard and in the
product drawer. Every business day in the range is returned, also the empty
ones.

- In or out is what a ledger line did to the balance, so an adjustment or a
  sales return counts on its own side. All transfer legs are left out: the
  goods did not enter or leave the business.
- `lines_in` / `lines_out` count ledger lines. `quantity_in` / `quantity_out`
  are null unless `product_id` is given, because pieces and kilograms cannot
  be added together.
- Days are business days in the configured time zone (Bangkok). A row from before
  `recorded_at_utc` existed is placed by `created_at` read as UTC.
