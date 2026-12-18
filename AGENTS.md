# AGENTS.md

## Project overview

**Driver Hub** (repo `Truck-driver-finance-app`) is the login hub for driver apps.
The tax product inside it is **Taxation Hub** (formerly Finance Hub / Haulage
Finance): consolidates tax services for drivers — work expenses,
income/remittances, receipt/payslip OCR, a live EOFY report, tax estimate and
forecast. **Fuel Hub** is the second picker app (replacing Work in Progress):
diesel efficiency from load/trailers/tank, NHVR freight corridors, government-style
price bands, fuel cards and GPS or offline route planning. Standard commands
(`start`, `dev`, `lint`, `test`) are in `README.md`.

- Frontend: framework-free SPA in `public/app.js` (provided verbatim). The
  backend + `public/index.html` exist to satisfy the exact DOM ids and API
  contract it expects.
- Backend: Node.js + Express (`server.js`, CommonJS). The domain logic in `lib/`
  (ATO standards, tax calculator, forecast, storage, OCR pipeline) is provided
  verbatim — treat those files as source-of-truth and avoid editing them.

## Cursor Cloud specific instructions

- Single service. Start with `npm start` (or `npm run dev` for `node --watch`).
  Listens on port `3000` bound to `0.0.0.0`. Root **`http://localhost:3000/`**
  is a public overview (screenshots + “open the app” + App Store / Play
  placeholders). The Driver Hub app is at
  **`http://localhost:3000/haulage/`**. `PORT` overrides the port.
  **Go Taxation Suite** (general PAYG / sole trader / partnership tax, same
  tabs as Taxation Hub) is at **`http://localhost:3000/suite/`** (overview
  also at `/welcome-suite`). Suite records live under `data/suite/`;
  ATO logic is in `lib/suite/` (not the truck-driver occupation tables).
  A dedicated Render host sets `APP_PRODUCT=suite` (service `go-taxation-suite`
  in `render.yaml`, disk `gotax-data`): `/` is the Suite overview, `/haulage`
  redirects to `/suite/`, every `/api/haulage` request uses the general ATO
  engine, and accounts stay on that service’s own disk — not the Driver Hub
  `haulage-data` disk. Official public hosts (HTTPS, not `http://`):
  **`https://godriverhub.com/`** on `haulage-finance` (`/`, `/privacy`,
  `/terms`, `/support`, `/haulage/` app — see `docs/custom-domain-driverhub.md`);
  **`https://gotaxationsuite.com/`** on `go-taxation-suite` (`/`, `/privacy`,
  `/terms`, `/support`, `/suite/` app — see `docs/custom-domain.md`). Do not
  attach the Hub domain to Suite or the Suite domain to Hub. Driver Hub Play
  WebView loads `https://godriverhub.com/haulage/` (the app). The apex is
  canonical; `www.godriverhub.com` only redirects to it. Do not point the
  WebView at `https://godriverhub.com/` (marketing homepage). Do not set Capacitor `server.url`
  (see `docs/store-listing-driverhub.md`). Keep Suite Play on the onrender
  `/suite/` URL until Suite DNS + TLS are verified. Native shells still
  load `/suite/` or `/haulage/`.  Build the Hub Play shell from `mobile/`, Suite from
 `mobile-suite/`. The Go Driver Hub iOS TestFlight shell is
 `mobile-driverhub/` (`com.gotaxation.godriverhub`, user-agent
 `GoDriverHubApp`, keychain `com.gotaxation.godriverhub.shell`). It loads
 `https://haulage-finance.onrender.com/haulage/` and may navigate <!-- pragma: allowlist secret -->
 `godriverhub.com` and `www.godriverhub.com` on `/haulage` paths. Do not
 set Capacitor `server.url` there, and do not reuse the Android token
 `DriverHubApp` or the Suite bundle id. Codemagic workflow
 `driverhub-ios-testflight` in `codemagic.yaml`. Optional Ace Host static pack: `npm run cpanel-site`
  (see `docs/cpanel-site.md`) — does not replace the Render official host.
  When Play / App Store listings exist, set `SUITE_PLAY_STORE_URL` /
  `SUITE_APP_STORE_URL` (Suite host) or `DRIVERHUB_PLAY_STORE_URL` /
  `DRIVERHUB_APP_STORE_URL` (Driver Hub host); until then the buttons stay
  “Coming soon”.
- **Go Taxation Hub marketing site.** `https://gotaxationhub.com/` (apex
  canonical; `www` 301s once to the apex — add only the apex on Render or
  the edge loops) is host-routed on `haulage-finance`, not a third service
  and not on `go-taxation-suite`. Same overview layout as godriverhub.com
  with Fuel Hub removed. Pages: `/`, `/support`, `/privacy`, `/terms`.
  Copy names Go Taxation Hub (Taxation Hub for the driver app) as part of
  the Driver Hub slate, currently the first built for the drivers by the
  drivers. Buttons say Open DriverHub and still go to
  `https://godriverhub.com/haulage/?app=taxationhub`.
  Do not change `APP_BASE_URL` (stays `https://godriverhub.com`). See
  `docs/custom-domain-taxationhub.md`.
- **CORS (Play / iOS).** Same-origin web needs no CORS. For cross-origin store
  shells, set `CORS_ORIGINS` (comma-separated) and/or `CORS_ALLOW_CAPACITOR=1`
  (`lib/cors.js`). Allowlisted origins get credentialed ACAO headers; session
  cookies use `SameSite=None; Secure` on those cross-origin requests. Do not
  use `*` with cookies.
- **Driver Hub gate.** `#title-screen` is the Driver Hub login. After `/auth/me`
  has a user, show the app picker (`#title-hub-picker`) unless
  `localStorage.driverhub-selected-app` is `"taxationhub"` (legacy `financehub`
  is migrated) or `"fuelhub"`. Choosing Taxation Hub unlocks `.app-shell`
  (sidebar brand **TaxationHub**). Choosing Fuel Hub unlocks `#fuelhub-shell`
  (`body.fuelhub-open`). The former Work in Progress tile is Fuel Hub.
  `body.auth-locked` hides both shells. Logout clears the selected app and
  returns to Driver Hub login. Brand wordmarks use Saira Condensed with a sky
  Hub accent (navy/amber UI palette).
-   **Fuel Hub.** `GET/POST /api/haulage/fuelhub*` (`lib/fuel-*.js`, `lib/fuelhub-store.js`,
  `lib/fuel-dashboard.js`, `lib/fuel-forecast.js`, `public/fuelhub.js`). Sidebar: Profile (same Driver Hub
  identity as Taxation Hub), Dashboard, Forecast, Plan fills, GPS, Truck & load, cards and
  prices.   Dashboard summarises the current planned/GPS run, previous saved trips,
  and cheapest truck-access diesel in the current area from NHVR corridor sites
  plus ACCC / FuelWatch / FuelCheck-style public tables (cards come off after).
  **Run assessment** (`lib/fuel-assessment.js`, Dashboard + GPS) tracks
  average and instantaneous L/100 km, litres used on the current track,
  trip km vs planned remaining, distance variance, reserve volumetric margin,
  distance-to-empty, fuel safety ratio (DTE / remaining; under 1.3 is slim),
  and idle/auxiliary litres from stationary GPS. These are planning estimates
  from the truck model plus GPS — not an ECU fuel-map.
  **Forecast** is the live-fueling counterpart of Taxation Hub Forecast:
  Conservative / Baseline / Optimistic L/km from freight tonnes, diesel mass in
  the tanks, and hours on the road (slower loaded running lifts litres). Averages
  across saved trips and lists each run. `POST /fuelhub/plan` (and `GET /fuelhub/forecast`)
  sizes a **minimum vs ideal fill** at a nominated town so a driver is not brim-filling
  at inflated west-QLD diesel — e.g. St George → Longreach → Barcaldine (refuel) then
  added freight Barcaldine → Emerald → Gracemere. GPS, last planned corridor, or last
  trip picks the area; no GPS falls back to gazetted sites that fit the work vehicle.
  Consumption uses combination, trailer count, payload, GCM and diesel mass (~0.84 kg/L).
  Planner ranks BP / Mobil / Shell / Ampol / Liberty / 7-Eleven / Pearl truck-access
  sites on NHVR corridors (Hume, Pacific, Newell, Warrego, Capricorn, Stuart, Eyre,
  Great Western, Bruce), fills before remote / out-west price step-ups, and suggests
  rest/refresh stops. Apple/Google maps are not the routing source.
  **Shared Driver Hub profile:** one login and `records.profile` (name, employer,
  licence class, driver type, salary, **work vehicle**, **registered fuel vehicles**)
  is used by Taxation Hub, Fuel Hub and later apps via `GET /hub/profile` /
  `lib/hub-profile.js`. Profile **driver type** (e.g. linehaul) plus **work vehicle**
  (rigid / semi / B-double / road train) set Fuel Hub combination and duty-cycle
  L/100 km on planned journeys (`lib/fuel-efficiency.js` `DRIVER_TYPE_FACTOR`).
  **Registered fuel classes** on `profile.fuelVehicles[]` (`lib/fuel-vehicle-class.js`)
  are edited on **Fuel Hub → Profile** (not Taxation Hub Profile): a manual, per-truck
  overlay unique vs a generic heavy rigid: sample codes
  **XN93DX** (380 L compact), **YN16BQ** (520 L standard), **YN17BQ** (680 L long-range)
  plus custom codes. The active vehicle’s tank (and a small class factor) drives
  Fuel Hub range and fill spacing; ATO work cars stay on `profile.cars`. Fuel Hub
  re-seeds the truck from that profile until the driver saves a Fuel Hub payload
  spec; a saved spec keeps payload but still uses Profile driver type and the
  active class tank. Tax ledger and fuel trips stay in the same user file under
  different keys — no account copy.
- **Profile licence class.** Profile “Licence class” is LR/MR → HR → HC → MC
  from annual salary (`lib/licence-class.js`: ≥$70k HR, ≥$79k HC, ≥$110k MC).
  Auto-updates as salary is typed; saved as `profile.licenceClass`. This is
  separate from ATO travel **salary bands** (band1/2/3), which the tax
  calculator still derives from salary for allowance caps.
- **Allowance caps (dashboard).** Sit below the Travel allowance days card.
  Band-1 daily stack is **$328.90** =
  meals $128 + overtime meal $38.65 + accommodation $138 + incidentals $24.25
  (TD 2025/4; higher bands raise accommodation/meals/incidentals). UI in
  `enhancements.js` + `lib/allowance-tally.js` shows grand total, roaming
  segment spend (breakfast/lunch/dinner/food/OT/accom/incidentals), and a
  day/week/month selector with per-day breakdown. Resets at midnight AEST.
- **Dashboard charts.** Snapshot pie shows **Net income (income in hand)**
  (green), **Deductible expenses** (amber) and **Net taxable income minus
  expenses** (blue) with live totals in the legend. Beside it, **Total Spend vs
  Net Income** is a second pie (blue income, red spend) with spend-as-%-of-income
  in the centre; the fourth top stat card shows the same percentage (replacing
  Est. tax inc. Medicare). Top stat card labels from verbatim `app.js` are
  rewritten in `enhancements.js`. Charts are large and side-by-side via
  `.dashboard-charts` in `enhancements.js` / `styles.css`.
- **Travel allowance days (dashboard + Financial Forecast).** Same card on
  `#dashboard-overnight-box` and `#forecast-overnight-box` via
  `GET /overnight-days` / `lib/overnight-days.js`. Days come from payslip Travel
  lines (`lib/travel-allowance-extract.js` — prefers HOURS/DAYS). Forecast
  **backfill** fills missing counters from linked receipt OCR
  (`lib/overnight-days-backfill.js`).
- **Living Away from Home (LAFHA) rates API.** `GET /lafha` / `lib/lafha.js`
  still exposes FY-aware truck-driver meal rates (TD 2025/4 → **$128/day**;
  TD 2026/4 → **$132.50/day**). Income menu includes “Living Away from Home /
  Travel allowance”. The former dashboard LAFHA rate snapshot and Recent
  activity panels were removed in favour of Travel allowance days + cleaner
  dashboard layout.
  **Income descriptions** use company + pay period
  (`Betts Transport, pay period 03/06/2026 to 09/06/2026`) via
  `lib/income-labels.js`, rejecting OCR clutter like “Payslip” / “Facsimile”;
  `GET /records` backfills older rows from receipt OCR when needed.
- The API is mounted at `/api/haulage/*`; `public/app.js` hardcodes that base as
  `${window.location.origin}/api/haulage`, so open the UI via the server (not a
  `file://`) on the same origin as the API. If `fetch` fails, app.js’s default
  toast says “start the server (npm start)…” — `enhancements.js` intercepts
  `/api/haulage` network failures, retries once (~1.5s, helps hosted cold starts),
  and surfaces a connection/wake-up message on non-localhost hosts instead.
- This project is **CommonJS** (no `"type": "module"` in `package.json`); the
  provided `lib/` modules use `require`/`module.exports`. Keep new server code
  CommonJS.
- Persistence is per-user JSON under `data/users/<name>.json` (plus
  `data/users.json` accounts) with receipt uploads under `data/receipts/` (all
  git-ignored). Writes go through `lib/atomic-write.js` (temp + rename). Guests
  get an empty in-memory shell by default (`ALLOW_GUEST_STORE=1` restores the
  legacy shared `data/driver-records.json`). `server.js` caches records in
  memory and persists after each mutation — editing JSON on disk while the
  server runs has no effect until restart; to fully reset, stop the server,
  delete `data/`, and restart.
- **Auth abuse controls.** `lib/rate-limit.js` rate-limits login/register/
  recover/support POSTs. After 10 failed logins the account is **hard-locked**
  (correct password refused) until `AUTH_LOCKOUT_MS` (default 30 min) expires,
  recovery reset, or primary mod clears failed logins.
- Receipt/payslip OCR: local **Tesseract.js** runs for images by default (its
  worker lazily downloads the `eng` model on first real scan; if that fails or
  the image is trivial, it gracefully falls back to a demo/manual result). Set
  `OPENAI_API_KEY` to enable cloud OCR (`gpt-4o-mini`), which is merged with the
  local result. PDF income docs use `pdf-parse`. All three (`tesseract.js`,
  `openai`, `pdf-parse`) are installed by `npm install`; `require('./lib/receipt-ocr')`
  pulls in `tesseract.js` at load, so it must remain installed for the server to boot.
- Lint/tests cover first-party code only: `public/app.js` and the provided
  `lib/*.js` modules are excluded from ESLint (see `eslint.config.js`); my own
  `lib/document-breakdown.js`, `server.js`, `public/enhancements.js` and the
  `*.test.js` files ARE linted. `npm test` (Vitest, `globals: true`) covers
  `tax-calculator.test.js` and `document-breakdown.test.js`. No build step.
- Multi-user accounts are layered on without editing the provided files.
 `lib/auth.js` stores accounts in `data/users.json` (salted PBKDF2) and holds
 sessions in memory (tokens); `server.js` reads the `haulage_sid` HttpOnly
 cookie, resolves `req.user`, and scopes every route to that user's own records
 file (`data/users/<name>.json`) via a per-user cache — anonymous requests use a
 shared guest store. `public/enhancements.js` renders the Profile-tab account
 panel (register/login/logout/presets) and a missing-data alert banner
 (`GET /alerts`), and reloads the page after an auth change so `app.js`
 re-fetches user-scoped data. Sessions reset on server restart (accounts/data
 persist); receipt image files are shared under `data/receipts/` (UUID names).
- **Email + recovery + password age.** Self-register requires an email and a
  password that passes `lib/password-strength.js` (fair/strong). Profile can
  update email / change password. Missing email and passwords older than 90 days
  appear in `/alerts`. After 10 failed logins (or “Forgot username / password?”),
  `POST /auth/recover/request` emails a link to `/haulage/recover.html` (reveals
  username + set new password). SMTP optional via `SMTP_HOST`, `SMTP_PORT`,
  `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM`, `APP_BASE_URL`. Without SMTP the API
  returns a same-origin `recoveryUrl` and the title-screen UI shows
  “Continue to reset password” (not an error).
- **Primary mod admin:** bootstraps the primary-mod account on startup
  via `auth.ensureAdminBootstrap()` (override with `HAULAGE_ADMIN_USERNAME` / # pragma: allowlist secret
  `HAULAGE_ADMIN_PASSWORD`). Admin-only routes: `GET /admin/users`, # pragma: allowlist secret
  `POST /admin/users` (create driver profile), `DELETE /admin/users/:username`
  (wipe account + records + receipt files; cannot delete primary mod),
  `GET /admin/users/:username` (`?includeDeleted=1` for soft-deleted ledger
  rows plus Fuel Hub snapshot), `POST`/`PUT` `/admin/users/:username/{expenses|income}` to add or save ledger rows, Fuel Hub CRUD under `/admin/users/:username/fuelhub/*`, `GET /admin/users/:username/receipts/:id/file`, plus ledger overrides
  `POST /admin/users/:username/{expenses|income}/unreconcile|restore|soft-delete`,
  and `POST /admin/users/:username/plan` with `{ plan: "pro_plus" | "free" }`
  to grant complimentary **Pro+** or force **Free** at any time (`planGrant`
  on the user record). Profile tab shows the admin panel via `enhancements.js`
  when `user.isAdmin`. Opening another user does not switch your signed-in
  session; the detail view can add, edit and remove that driver’s Taxation Hub
  ledger and Fuel Hub data, unlock reconciliations, restore accidental deletes,
  and upgrade/downgrade plans for both apps.
- **Ledger reconcile.** Expense and income ledgers get a select-all column and
  per-row checkboxes. When any open row is ticked, **Reconcile entries** appears
  in the ledger header — `POST /expenses/reconcile` or `POST /income/reconcile`
  (`lib/ledger-lifecycle.js`) locks those rows (`reconciled` / `reconciledAt` /
  `reconciledBy`). Reconciled rows cannot be edited or deleted by the driver.
  Deletes are soft (`deletedAt` / `deletedBy`) so tax/summary views use
  `withActiveLedger`; the primary mod can restore or force-remove via the admin
  panel.
- Scan enrichment is layered on without editing the provided files:
  `lib/document-breakdown.js` computes the typed component breakdown + ATO
  compliance and `server.js` folds it into the `/receipts/scan` response
  (`componentBreakdown`, `compliance`, and typed `detectedTotals`).
  `public/enhancements.js` (loaded after `app.js` in `index.html`) wraps
  `fetch` to capture that response and renders the breakdown/compliance panel
  into the scan-review box, and adds a click-to-enlarge image lightbox. Because
  the provided OCR extractors don't parse super/PAYG as named fields, those
  components are estimated/flagged unless a clear scan or `OPENAI_API_KEY`
  surfaces them — the full breach/within-policy grading is covered by unit tests.
- **Scanned / image-only PDFs** (a photo or scan saved as a PDF, no text layer)
 are OCR'd via `lib/pdf-ocr.js`: it rasterises pages with **`mupdf`** and reruns
 the provided `extractTotalsWithTesseract`. `server.js` `/receipts/scan` calls
 this fallback only when the PDF text layer yields no dollar total
 (`pdfResultNeedsOcr`), for both expense and income docs. Note `mupdf` is an
 **ESM-only** package with top-level await, so this CommonJS repo loads it via
 dynamic `import()` (lazy, cached) — do not `require()` it. No native build is
 needed (pure WASM), so it runs on Render as-is.
- Scanned expense receipts and income invoices are **labeled on save** as
  `DD.MM.YY AUD$123.45.ext` (image or PDF). `lib/document-label.js` builds the
  name; `/receipts/scan` applies an initial OCR-based label and
  `/receipts/:id/confirm` rewrites it from the approved date/amount (income
  prefers gross). On-disk files stay UUID-named under `data/receipts/`; the
  label is `receipt.filename` (downloads, share, gallery title).
- **Hosted multi-user (Render):** accounts live under `data/` on a **persistent
  disk** (`render.yaml` → `haulage-data` for Driver Hub, `gotax-data` for Go
  Taxation Suite, both mounted at `/opt/render/project/src/data`).
  Without that disk, every deploy wipes users — the admin list then only shows
  the primary mod. Drivers must register on the **same hosted URL**; local
  laptop accounts do not appear on Render. The two Render services do not share
  a disk or user list.
- **Full-store backups.** `lib/backup.js` writes daily `.tar.gz` archives of
  accounts, per-user JSON, receipts, history and support messages to
  `data/backups/` (keeps `BACKUP_KEEP`, default 7; Render uses 5). Prunes old archives and stale `.partial` files before each run; retries once on disk-full. Clock-aligned scheduler
  defaults to **17:00 Australia/Sydney** (`BACKUP_AT`, `BACKUP_TIMEZONE`); if
  the process was down at 5pm it catch-ups once later that day. Flushes the
  in-memory records cache before each run. Primary mod can list / download /
  run now / restore from Profile → admin panel; with the admin panel open
  around 5pm, today’s archive auto-downloads once to that browser. Restore
  requires `confirm: "RESTORE"` and takes a safety backup first. Optional
  off-site: `BACKUP_OFFSITE_DIR` and/or `BACKUP_S3_BUCKET` + AWS credentials;
  optional notify via `BACKUP_NOTIFY_EMAIL` / `SUPPORT_EMAIL` when mail is
  configured. Hands-off off-site copy: GitHub Action
  `.github/workflows/daily-backup.yml` (+ secrets `HAULAGE_BASE_URL`,
  `HAULAGE_ADMIN_USERNAME`, `HAULAGE_ADMIN_PASSWORD`) archives to Actions # pragma: allowlist secret
  artifacts at 5pm Sydney; optional S3 still available.
- **Render deploy branch must be `main`.** Service `haulage-finance`
  (`srv-d9ga1gernols73c55bm0`) auto-deploys on commit. Blueprint service
  `go-taxation-suite` is the second Render web service for Go Taxation Suite
  (`APP_PRODUCT=suite`, health `/suite/`, disk `gotax-data`). After this lands
  on `main`, sync the Blueprint (or create the web service by hand from the
  same GitHub repo) — adding it to `render.yaml` does not create the instance
  until Render applies the Blueprint. There is one shared app build per service
  for admin and every profile (per-user data only differs under `data/users/`
  or `data/suite/users/`). If the dashboard Production Branch is left on an old
  `cursor/…` feature branch, merges to `main` will not reach users — switch the
  branch back to `main` and redeploy.
- **Duplicate scan guard:** `/receipts/scan` runs OCR then
  `lib/duplicate-receipt.js` matches existing expenses/income/receipts on
  **date + vendor + amount**. If matches exist and `forceDuplicate` is not set,
  the API returns `possibleDuplicate` without saving. `enhancements.js` shows
  “possible duplicate detected, do you wish to continue with the upload?” —
  Cancel returns 409 to `app.js`; Continue re-posts with `forceDuplicate: true`.
- **Scan vs ledger:** `/receipts/scan` saves the photo to the gallery immediately;
  the income/expense ledger row is created only on **Approve**
  (`POST /receipts/:id/confirm`). Unconfirmed scans get `awaitingConfirm` on
  `/records`; soft-deleted ledger rows with a remaining photo get
  `missingLinkedLedger`. Income/Expenses show a banner plus gallery
  “Finish approval” / “Discard” / “Restore” (`POST /income|:expenses/:id/restore`).
  Confirm is idempotent for already-linked or soft-deleted income.
- **Bank statement CSV import.** Expenses and Income each have **Import bank
  statement (CSV)**. `POST /csv/preview` (JSON `csv`/`text` or multipart `file`)
  parses AU bank exports (Date + signed Amount, or Debit/Credit; comma /
  semicolon / tab) via `lib/csv-import.js`, then `POST /csv/import` writes the
  reviewed rows. Login required; guests 403. Debits default to expenses, credits
  to income — the driver flips purpose/category, unticks personal transfers, and
  confirms possible duplicates. Rows save as `source: csv_import` / `noReceipt`
  and do **not** count toward the Free 15-upload cap (no receipt file is stored).
  Cap is 400 rows / 1 MB. Not an ATO lodge.
- **Expenses tab** covers general work receipts (scan/manual, totals, receipt
  gallery + ledger). **Car Expenses** is a separate sidebar item under Income
  (`#view-car-expenses`): ATO D1 cents/km or logbook, plus fuel / repairs /
  tyres / rego–insurance / parking–tolls via `listSpecialClaimCategories`, with
  its own car receipt gallery + car ledger. Car Expenses also stores **work
  vehicle presets** on `profile.cars` (make, model, registration, engine size,
  speedometer/odometer reading, estimated work-use % slider; activate/deactivate;
  green Active indicator + compiled text box) via `lib/profile-cars.js`. The
  work-use slider defaults to the ATO D1 public logbook worked example (~63%).
  Active-car work-use % prefills Car Expenses claim forms and deductible
  previews (actual running costs). Car rows stay in the same `expenses` store;
  the UI filters by car category ids. The general expense menus hide the whole
  **Vehicle & fuel** group (car claims only via Car Expenses) and show a
  **Medical** group containing Medical equipment (`compulsory_assessment`). Nav
  no longer has a separate Scan receipt item; `setView("receipts")` redirects
  to `expenses`. General upload includes a collapsible **Recommended best way
  to scan your receipts** guide (`public/assets/receipt-photo-guide.gif`) and a
  **Scan with camera** flow (`enhancements.js`) with a live amber receipt frame
  so drivers can fit the top of the slip and the date before capture.
- **Expense scan approval:** when OCR finds multiple line amounts, only the
  overall/grand total (or largest amount if unlabeled) is primary. The confirm
  UI asks to approve that single total — other line amounts are informational
  and do not need adjusting before save. Income scans still show multi-field
  amounts (gross/net/etc.) but the **primary / approve amount** prefers
  **net income / net pay** via `lib/income-total.js` (falls back to the largest
  non-GST/PAYG/YTD figure when no net wording is present). Clicking another
  detected total re-highlights that row (amber + “Selected”) via
  `enhancements.js` — app.js updates the amount but left the old primary class.
- **ABN + vendor memory.** After OCR, `lib/abn-entity.js` picks the best
  checksum-valid ABN with the entity/vendor name attached to it (prefers
  supplier/employer ABNs near the business header; demotes customer/buyer ABNs)
  for both expense receipts and income payslips/invoices, then
  `lib/vendor-enrichment.js` uses that ABN as the key to remembered business
  names. Once ABN/name establish a known **business type** (e.g.
  Woolworths/Coles/ALDI → `groceries_travel`, Bunnings → `tools_equipment`,
  bakery → `meals`, butcher/greengrocer → `groceries_travel`, pharmacy →
  `first_aid`, department/discount/thrift/boutique/florist →
  `business_supplies`, electronics → `tools_equipment`, bookstore →
  `trade_subscriptions`, Officeworks → `office_admin`), that category always
  overrides weak OCR (`other_work`) and conflicting remembered defaults.
  **Dual-purpose** servos / convenience (7-Eleven, BP, Shell, Ampol, Coles
  Express, generic “convenience store”, …) pick category from **receipt line
  items**: diesel/petrol/pump → `fuel`; coffee/snacks/hot food → `meals` (or
  `groceries_travel` for packed grocery-like lines); bare 7-Eleven / convenience
  dockets default to `meals` instead of `other_work`. Otherwise vendor memory +
  text heuristics apply. Confirm UI prefills vendor/entity, ABN, and the dollar
  total together. Income confirm gets an ABN field via `enhancements.js`.
  **Canonical chain names:** after OCR, enrichment rewrites junk/boilerplate
  vendor strings (e.g. `TAX INVOICE`, `7 EIEVEN`, random letters) to clean names
  like `7-Eleven` when the brand appears in the vendor field or receipt header —
  without editing the verbatim OCR modules. **Site / trading names** printed on
  the receipt (e.g. `BP Archerfield`, `United Crestmead`, `7-Eleven Store 2145`)
  are kept; conflicting ABN memory (often a Pty Ltd legal entity) must not
  overwrite them. When no known chain matches, the header business name is still
  preferred over a bare Pty Ltd line. Plausible independent trading names are
  left alone.
- **Expense period filter (no visual tag).** Rows outside the selected
  day/week/month/year still get `out-of-period` and stay out of period totals;
  `enhancements.js` removes the “outside period” label so the ledger stays clean.
- **Ledger edit + period filter.** Expense/income rows get an **Edit** button
  (beside Delete) that opens a modal and `PUT /expenses/:id` or `PUT /income/:id`
  via `lib/ledger-edit.js` (receipt links preserved). Edit/Delete are disabled
  once a row is reconciled. Expense ledger + expense receipt gallery filter by
  **week** (Mon–Sun labels like `27/07 – 02/08`) next to the FY dropdown
  (`localStorage` `haulage-ledger-week-*` / `haulage-gallery-week-*`, including
  the literal value `all`); income ledger still uses a month dropdown
  (`haulage-ledger-month-*`). “All weeks” keeps full-year search within the
  selected FY — persist `all` explicitly so re-renders do not snap back to
  this week. On each new **Monday** (local time), `enhancements.js`
  registers an empty week slot (`haulage-started-weeks`), sets
  `haulage-active-week-start`, points expense filters at that week, and toasts —
  no blank expense row is invented.
- **Expense scan totals.** Photo/PDF scans prefer amounts linked to **TOTAL** /
  **SALE TOTAL** (and grand/amount due) via `lib/expense-total.js`, so card
  tenders (VISA/EFT) and line items do not become the approved total.
- **AU dates → FY.** Scans resolve the document date via `lib/aus-date.js`:
  `DD/MM/YYYY` is day/month (so `08/05/2026` → `2026-05-08` → FY **2025-26**).
  Labeled invoice/payment dates beat a leading YTD/period-start date that local
  OCR often grabs first. Confirm/save payloads are coerced the same way.
  Document years are clamped to **today − 20 … today + 1**; two-digit years
  outside that window (e.g. OCR `70` → 2070) are rejected so far-future FYs
  are not created — the confirm date then falls back empty/today. **Year-digit
  OCR slips** on thermal print (especially `6↔8`, e.g. `18/08/2026` read as
  `18/08/2028`) are repaired to the nearest plausible year that keeps the same
  day/month when the OCR year is out of window or more than a day in the future.
- **FY picker window (6 past / 3 future).** Top-bar / Profile / ledger FY
  dropdowns show **6 past + current + 3 future** Australian financial years
  (`lib/fy-window.js`; `enhancements.js` overrides verbatim `app.js` which
  still builds a wider ±15/20 list). The window is relative to today and
  slides automatically each 1 July — no manual year catalog. A selected FY
  outside the window stays listed so an existing profile year is not lost.
- **Login required to write.** Guests (no session) get `403` on mutating API
  routes — sign in on the Profile tab first. Any signed-in profile can add/edit
  their own data; admin-only routes (`/admin/*`) still require the primary mod.
  Open without login: `GET`s, `/auth/login`, `/auth/logout`, `/auth/register`,
  and `/expenses/preview`.
- **Uploads require login.** `/receipts/scan`, `/receipts/manual`, and
 `/receipts/:id/confirm` return 401 if there is no session — files save into
 `data/users/<name>.json` + `data/receipts/`. Receipts store `purpose`
 (`expense`|`income`); expense/income galleries filter by purpose. Duplicate
 matching is also purpose-scoped so an expense receipt does not block a
 payslip upload.
- **Support tab** (sidebar bottom-left): contact form posts to
 `POST /api/haulage/support/contact` (open to guests). Messages persist in
 `data/support-messages.json`. Delivery order in `lib/mail.js`: **SMTP**
 (`SMTP_HOST` + `MAIL_FROM` + usually `SMTP_USER`/`SMTP_PASS`) → **Resend**
 (`RESEND_API_KEY`). On success the developer inbox
 (`SUPPORT_EMAIL` / `support@godriverhub.com`) gets the enquiry and the user
 gets a confirmation email. If neither channel is configured, the server
 still saves the request and tries **FormSubmit** from the server
 (`support@godriverhub.com`). Drivers never see a FormSubmit activation
 prompt — the Support tab always confirms the request was received and offers
 a mailto copy. Help blurbs live in
 `public/enhancements.js`. A general **Disclaimer** box at the bottom of
 Support states the app is not financial advice and is an assistance tool for
 receipts/entries — seek accredited tax, financial or legal advice.
- **Freemium / Pro.** Free plan: **15 uploads/month**
  (scans + manual receipts) + **1 on-screen EOFY report** (live `/summary` +
  `/report` in the app). Pro: unlimited uploads, PDF + JSON accountant
  export, forecast. Driver Hub / Taxation Hub Pro is **$5/mo or $60/yr**;
  Go Taxation Suite Pro is **$10/mo or $110/yr** (do not reuse the Driver Hub
  Stripe Price ids). **New profiles start on Free** (self-register or
  admin-created). They pay for **Pro** via Profile → Plan → **Upgrade to Pro**
  (Stripe Checkout: monthly or yearly), or the primary mod grants complimentary
  **Pro+** (`planGrant: pro_plus`) — same entitlements as paid Pro, different
  badge. A leftover `proTrialEndsAt` from older signups is still honoured until
  it expires. A **Free / Pro / Pro+** badge shows under Taxation Hub in the
  sidebar and on the Driver Hub app picker. Paid Pro users can **Cancel
  subscription** (`POST /billing/cancel`) to stop renewal while keeping Pro
  until `currentPeriodEnd`, or **Keep Pro renewing** (`POST /billing/resume`);
  Manage billing still opens the Stripe Customer Portal. Free users get
  **one** soft Pro upgrade prompt per calendar month after using **half**
  their free uploads (8 of 15); hard `402` still applies at the cap.
  **the primary mod** may also set `planGrant` to `pro_plus` or `free` anytime
  (Profile → Primary mod → Plan). Soft gates return `402` with `UPLOAD_LIMIT` /
  `PRO_REQUIRED` (checked before OCR on scan/manual; PDF/forecast Pro-gated).
  Stripe Checkout + Customer Portal via `lib/billing-stripe.js`
  (`STRIPE_SECRET_KEY`, `STRIPE_PRICE_ID`, `STRIPE_PRICE_ID_YEARLY`,
  `STRIPE_PRICE_ID_SUITE`, `STRIPE_PRICE_ID_SUITE_YEARLY`,
  `STRIPE_WEBHOOK_SECRET`, `APP_BASE_URL`); webhook at
  `POST /api/haulage/billing/webhook` (raw body) — a later paid Stripe
  activation clears a forced-Free grant. Public `GET /billing/trial` (alias
  `/billing/founding`) powers signup copy (`startsOn: "free"`). Without Stripe
  keys, Free quotas still apply; checkout returns a clear error.
- **Profile presets (work-use % + default category).** Profile → Presets saves
  `defaultWorkUsePercent` and `defaultCategory` on the account. These pre-fill
  the general expense / scan-confirm forms (`public/enhancements.js`) and act
  as server fallbacks (`lib/user-presets.js`) when a scan’s category is still
  weak (`other_work`) after vendor/OCR enrichment — strong business-type /
  line-item categories still win. Work-use % scales deductible totals on
  expenses (not income). Car claim work-use still comes from the active
  vehicle profile, not this preset.
- **Version label** sits under the Support button (sidebar bottom-left) and on
 the title/login screen. Source: `lib/version.js` / `GET /api/haulage/version`.
 Bump `HAULAGE_PR_NUMBER` with each new PR, and add that release as the
 first entry in `lib/suite-patch-notes.js` (same PR number, point-form summary of
 what shipped). That list is the public Updates page at
 `https://gotaxationsuite.com/updates`. Display ladder: PR 1–50 →
 `Version .1`…`Version .50`; next → `Version 1.00`, then `1.01`…`1.50`,
 then rounds to `2.00`, then `2.01`…`2.50` → `3.00`, and so on (after 1.00
 each major includes minors `.00`–`.50` before the next whole number).
 Driver Hub public patch notes are `/patch-notes` (`lib/patch-notes.js`),
 Hub host and localhost only — not Suite, not gotaxationhub.com. When a
 Driver Hub change bumps `HAULAGE_PR_NUMBER`, append one entry there with
 that version label. See `docs/custom-domain-driverhub.md`.
