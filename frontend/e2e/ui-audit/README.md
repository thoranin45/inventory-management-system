# UI audit (UI-QA-1)

A Playwright suite that opens every signed-in page in every viewport × theme ×
language and writes down what a reviewer would otherwise have to spot by eye:
sideways scrolling, tables whose columns are off screen, raw message keys or
codes, untranslated text, console and HTTP errors, and WCAG problems found by
[axe-core](https://github.com/dequelabs/axe-core).

It is separate from the P8 smoke suite (`playwright.e2e.config.ts`,
`e2e/smoke/`). It is **not run in CI** and it is **report-only** by default: the
run passes and the findings go to `ui-audit-report/`.

The audit only navigates. It signs in once through the login page, then opens
pages; it never clicks, types into forms or writes data.

## Where to run it

Against a local or staging stack with demo data. **Never point it at
production without the Owner's approval:** it signs in with a real account and
its screenshots show whatever data the pages show.

A full run makes a few thousand API calls through the Next.js server, which
FastAPI sees as one client. Start the API with raised rate limits, as for the
smoke suite:

```bash
# repo root, against a disposable database with demo data
AUTH_RATE_LIMIT_MAX_REQUESTS=1000 RATE_LIMIT_MAX_REQUESTS=100000 uvicorn app.main:app --host 127.0.0.1 --port 8081

# frontend/
npm run build
API_BASE_URL=http://127.0.0.1:8081 npx next start -H 127.0.0.1 -p 3000
```

## Running

From `frontend/`, with an existing admin account on that stack:

```bash
npx playwright install chromium   # once, unless E2E_CHROMIUM_PATH is set
E2E_ADMIN_USERNAME=<admin> E2E_ADMIN_PASSWORD=<password> npm run test:ui-audit
```

A quick pass over a few pages:

```bash
UI_AUDIT_PROFILE=quick UI_AUDIT_ROUTES=/dashboard,/invoices,/ar-aging \
E2E_ADMIN_USERNAME=<admin> E2E_ADMIN_PASSWORD=<password> npm run test:ui-audit
```

Then open `ui-audit-report/summary.md`.

### Settings

| Variable | Default | Meaning |
| --- | --- | --- |
| `E2E_BASE_URL` | `http://127.0.0.1:3000` | The app. |
| `E2E_ADMIN_USERNAME` / `E2E_ADMIN_PASSWORD` | (required for admin) | The account the pages are seen as. |
| `UI_AUDIT_ROLE` | `admin` | `warehouse` audits as `E2E_WAREHOUSE_USERNAME` / `E2E_WAREHOUSE_PASSWORD`, which must be an existing user: the audit never creates users. |
| `UI_AUDIT_PROFILE` | `full` | `full`: phone 390, tablet 834 and desktop 1440 × light/dark × TH/EN (12 combinations). `quick`: desktop light TH, phone light TH, desktop dark EN. |
| `UI_AUDIT_ROUTES` | every page | Comma-separated paths to audit instead of every page. |
| `UI_AUDIT_EXTRA_ROUTES` | none | Paths to add, e.g. `/picking/3,/purchase-orders/7/receive` for pages that need an id. |
| `UI_AUDIT_AXE` | on | `off` skips the axe-core scan. |
| `UI_AUDIT_SCREENSHOTS` | `findings` | Full-page screenshot of pages with findings; `all` or `off`. |
| `UI_AUDIT_STRICT` | off | `1` fails every page that has an error-level finding. |
| `UI_AUDIT_WORKERS` | `2` | Parallel browsers. The audit only reads, so workers can share one database. |
| `E2E_CHROMIUM_PATH` | none | Use an already-installed Chromium. |

The page list comes from `src/app/(app)/**/page.tsx`, so a new page is audited
without editing this suite. Pages with an id in the path (`[id]`) are listed in
the report as not visited; add real paths for them with `UI_AUDIT_EXTRA_ROUTES`.

## What it checks

| Rule | Level | Finds |
| --- | --- | --- |
| `locale-not-applied` / `theme-not-applied` | error | `<html lang>` or `data-theme` is not the language or theme the page was opened with. |
| `page-scrolls-sideways` | error | The page is wider than the viewport. |
| `table-columns-off-screen` | warning | A table is wider than its scroll box; lists the header columns the user must scroll sideways to see. |
| `missing-h1` | warning | No visible `<h1>` page title. |
| `raw-i18n-key` | error | A dictionary key such as `invoices.title` is shown instead of its text. |
| `unfilled-placeholder` | error | `{name}`-style placeholders left in the text. |
| `junk-value` | error | `undefined`, `NaN`, `Invalid Date` or `[object Object]` shown to users. |
| `null-text` | warning | The word `null` is shown. |
| `raw-enum-code` | warning | Codes such as `READY_TO_SHIP` shown instead of a label. |
| `untranslated-text` | warning | A Thai page shows English-only dictionary text, or the other way round. |
| `page-error` / `console-error` | error | Uncaught exceptions and `console.error` messages. |
| `http-5xx` / `http-4xx` | error / warning | Failed requests to the app (BFF and pages). |
| `network-not-idle` | warning | Requests still open 10 s after the page loaded. Next.js link prefetches are not counted. |
| `navigation-failed` / `redirected` | error / warning | The page did not open, or ended on another path. |
| `axe:<rule>` | error for critical and serious, warning for the rest | WCAG 2.0, 2.1 and 2.2 A/AA rules. One finding per element (at most 5 per rule and page). |

## Reading the report

`ui-audit-report/` (git-ignored) holds:

- `summary.md`: findings grouped as distinct problems. A problem in a shared
  component, such as a header button, is listed once with every page and
  combination where it was seen. axe elements are described by tag, classes
  and page area, so the same element matches across pages and languages. A
  table that is too wide is listed once per page and screen size, with the
  hidden columns as seen in the first language.
- `findings.json`: every page view with its findings, for scripts.
- `screenshots/`: screenshots of pages with findings. The app scrolls inside
  its content area, so a screenshot shows the first screen only; a problem
  further down the page is in the findings but may not be in the picture.

The checks are mechanical. They cannot tell whether a number, a label or a
business rule is right (for example a VAT row that should be shown, or two
buttons with the same label), so they complement manual UAT rather than
replace it. Some findings need judgement: `raw-enum-code` can match a code that
is meant to be shown, and `table-columns-off-screen` on a phone is often
acceptable when the first columns are the important ones.
