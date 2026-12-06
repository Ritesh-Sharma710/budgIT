# budgIT — Personal Budget, Expense & Savings Tracker

A modern, privacy-first personal finance tracker. Record income and expenses, plan monthly
budgets, fund savings goals, and read your money back through interactive dashboards and
monthly/annual reports.

Everything is **local-first**: your financial data lives in your own browser (IndexedDB) by
default. You can optionally connect a Google Sheets spreadsheet that you own as a cloud mirror,
using a free browser-only OAuth flow. There is no paid backend, no client secret and no analytics
on your data.

> The original product specification this project is built against lives in
> [`docs/SPEC.md`](docs/SPEC.md).

---

## Status

| Phase | Scope | State |
| ----- | ----- | ----- |
| 1 | Repository inspection & implementation plan | ✅ |
| 2 | Financial data model, calculation rules, storage abstraction | ✅ |
| 3 | Responsive dashboard, navigation, transactions, budgets, savings goals | ✅ |
| 4 | Interactive charts, monthly & annual reports | ✅ |
| 5 | Local persistence hardening, import/export, backup/restore | ✅ previewed restore, automatic folder backups, AES-256-GCM, Excel export, CSV dedupe, offline shell |
| 6 | Google OAuth + Google Sheets sync | ✅ user-owned Sheets mirror, migration preview, conflict handling |
| 7 | Testing, accessibility, responsive polish, deployment docs | ✅ |

---

## Tech stack

| Concern | Choice |
| ------- | ------ |
| UI | React 19 + TypeScript |
| Build | Vite 8 |
| Styling | Tailwind CSS v4 (CSS-first config) + shadcn-style primitives |
| Components | Radix UI primitives, hand-rolled in `src/components/ui` |
| Charts | Recharts 3 |
| Local persistence | IndexedDB via Dexie 4 |
| State | Zustand (UI preferences) + Dexie live queries (financial data) |
| Notifications | Sonner (touch-friendly toasts, visible on mobile) |
| Dates | Custom timezone-safe helpers (`src/lib/date.ts`) |
| CSV | PapaParse |
| Tests | Vitest + Testing Library + jsdom |

## Getting started

Requires **Node 20.19+ or Node 22.12+** (Node 22 LTS recommended; Node 24 also works).

```bash
npm install
npm run dev        # http://localhost:5173
```

Other scripts:

```bash
npm run build        # typecheck + production bundle + static-host extras
npm run preview      # preview the production build
npm run typecheck    # tsc project references, no emit
npm test             # run the unit test suite once
npm run test:watch   # watch mode
npm run check:deploy # verify dist/ contains the deployment-critical files
```

No environment variables are required for local-only mode. Google Sheets sync is optional and
needs a free Google OAuth client ID:

```bash
cp .env.example .env.local
# then set VITE_GOOGLE_CLIENT_ID=...
```

See **[docs/GOOGLE_SHEETS.md](docs/GOOGLE_SHEETS.md)** for the full Google Cloud setup, OAuth
origins, spreadsheet schema, sync/conflict rules, privacy details and hosting checklist.

---

## Backup, recovery & encryption

Open **Settings → Backup** for the full workflow:

- complete JSON backups with schema version, timestamp and an integrity checksum;
- optional **AES-256-GCM** encryption with PBKDF2-SHA-256, a fresh salt and a unique 96-bit IV per
  file — passwords and derived keys are never stored;
- automatic backups to a folder you choose with the File System Access API, plus a download
  fallback, redundancy checks and clear failure reporting;
- previewed restore with merge or replace, duplicate detection and conflict reporting;
- monthly and yearly **Excel** exports with transaction and category breakdowns.

See **[docs/BACKUP_RECOVERY.md](docs/BACKUP_RECOVERY.md)** for the full workflow, browser
permission behaviour, wrong-password and corruption handling, and troubleshooting.

---

## Architecture

```
src/
├── domain/            # Pure business logic — no React, no storage, no network
│   ├── types.ts       # Typed domain model (single source of truth)
│   ├── constants.ts   # Default categories, payment methods, widget metadata
│   ├── calculations.ts# Aggregation, savings rate, budgets, goals, trends
│   ├── validation.ts  # Form / import validation rules
│   └── dedupe.ts      # Duplicate detection signatures
├── lib/               # Small, dependency-free helpers
│   ├── date.ts        # Timezone-safe calendar + month arithmetic
│   ├── money.ts       # Rounding, currency formatting (₹), safe maths
│   ├── id.ts          # Stable, opaque ID generation
│   ├── checksum.ts    # Deterministic backup integrity digest
│   ├── download.ts    # Blob download helper for backups/CSV/Excel
│   ├── fs-access.ts   # File System Access API + folder-handle storage
│   ├── prefs.ts       # Tiny localStorage preferences (never financial data)
│   └── utils.ts       # cn(), misc
├── data/              # Persistence — the only layer that touches storage
│   ├── db.ts          # Dexie / IndexedDB schema
│   ├── repositories.ts# Typed CRUD per entity
│   ├── backup.ts      # Export / validate / preview / import / erase
│   ├── backup-crypto.ts# AES-256-GCM encrypted backup envelope
│   ├── auto-backup.ts # Scheduled / change-triggered local backups
│   ├── xlsx.ts        # Dependency-free Excel workbook export
│   ├── csv.ts         # Pure CSV parse & serialise
│   ├── csv-import.ts  # DB-aware preview, dedupe and atomic CSV writes
│   ├── table-meta.ts  # Human labels for backup tables
│   ├── demo.ts        # Optional, clearly-labelled, removable demo data
│   └── storage/       # StorageAdapter abstraction (local + Google Sheets)
├── google/            # Optional Google Sheets integration
│   ├── auth.ts        # Google Identity Services token flow (no secret/backend)
│   ├── client.ts      # Minimal Sheets/Drive REST client with retry + error mapping
│   ├── schema.ts      # Worksheet schema, serialisation, header validation
│   ├── merge.ts       # Pure merge, conflict and tombstone rules
│   ├── sync.ts        # Remote read/write, structure setup, revision checks
│   ├── service.ts     # Sign-in, migration, auto-sync, disconnect, erase
│   └── connection.ts  # Non-sensitive connection metadata (never tokens)
├── state/             # Zustand stores + Dexie live-query hooks
├── components/        # ui/ (primitives), layout/, charts/, dashboard/, ...
├── pages/             # Route-level screens
└── test/              # Vitest setup
```

`public/sw.js` is a dependency-free service worker that caches the app shell in production builds,
and `public/manifest.webmanifest` (with PNG install icons) makes the app installable. Vite copies
both verbatim. The build also emits `404.html`, `200.html` and `.nojekyll` for static hosts that
need an SPA fallback.

**Separation of concerns:** UI components never talk to Dexie or the network directly. Pages
depend on hooks in `state/`, hooks depend on `data/repositories`, and all arithmetic comes from
`domain/calculations`. Google Sheets is another `StorageAdapter` plus a sync engine, so the same
vocabulary and tested calculations apply in both modes.

### Financial rules (implemented once, in `domain/calculations.ts`)

- **Net savings** = total income − total expenses.
- **Savings rate** = net savings ÷ income × 100, or *null* (rendered as `—`) when income is 0.
- **Budget remaining** = monthly budget − actual expenses.
- **Annual net savings** = annual income − annual expenses.
- **Savings & investment contributions** and **transfers** are tracked separately and are **not**
  counted as consumption expenses, so savings are never double-counted. A setting can fold
  contributions into expenses for users who prefer that view.
- Categories without a configured budget are **never** treated as a zero budget — they show
  "no budget set" instead of a false 100% overrun.

### Data & privacy

- **Local mode** uses IndexedDB (Dexie). `localStorage` is only used for small UI preferences
  (for example the last backup timestamp and non-sensitive Google connection metadata) and never
  holds financial records or access tokens.
- **No telemetry.** Nothing is sent to analytics or logging services.
- Local data lives in one browser profile on one device — the UI says so plainly, and provides
  JSON export/import plus CSV as a portable backup that is never locked into the app.
- **Optional Google Sheets mode** keeps a structured spreadsheet in the user's own Drive. It uses
  Google Identity Services’ browser token model: no backend, no client secret, and the access token
  is kept in memory only. The requested scopes are `openid`, `email`, `profile` and
  `https://www.googleapis.com/auth/drive.file`; the app can only see spreadsheets it created (or
  that the user explicitly picked).
- **Sync is local-first and previewed.** IndexedDB remains the cache; writes happen locally first,
  then a debounced sync reads the sheet, merges by `updatedAt`, applies changes and writes only
  changed rows. Deletions use `_Deleted` tombstones, `_Meta.revision` prevents lost updates, and
  transient failures retry with backoff. The connection dialog shows exact counts before the first
  migration and requires explicit confirmation for replacement strategies.
- **Disconnect** revokes Google access and keeps the spreadsheet and local data. **Erase all data**
  in cloud mode clears the spreadsheet, erases the local database and disconnects; if the sheet
  cannot be reached, nothing is erased.
- **Restoring a backup is previewed before it writes anything:** per-table incoming/current
  counts, new vs. existing records, and conflicts are shown. Merge keeps local records and
  resolves conflicts by newest `updatedAt`; Replace wipes first and requires an explicit
  confirmation plus an optional pre-restore download.
- **CSV import is previewed and atomic:** unreadable rows are listed with line numbers, unknown
  categories can be created, and duplicates (same date, type, amount, category and description)
  are detected against stored records and within the file. The user can choose to skip them.
- **Offline:** production builds register a small service worker that caches the app shell, so
  the already-local experience keeps working without a network connection. Development builds
  do not register it.
- Browser storage is **not** automatically encrypted; the app does not claim otherwise.
- "Erase" on the **Data & Storage** page restores default categories, payment methods and settings
  afterwards. In Google Sheets mode it also clears the connected spreadsheet and disconnects first.

---

## Deployment

`npm run build` produces a fully static app in `dist/`. It can be hosted for free on Vercel,
Netlify, Cloudflare Pages or any static file host. Repository configs are included for all three:
`vercel.json`, `netlify.toml`, `public/_redirects` and `public/_headers`.

```bash
npm ci
npm run typecheck
npm test
npm run build
npm run check:deploy
npm run preview -- --port 4173 --strictPort
```

Deploy only the generated `dist/` folder. Set `VITE_GOOGLE_CLIENT_ID` in the host's **build**
environment if you want Sheets sync (optional; omit it for local-only mode), serve over HTTPS,
and add the exact production origin to the Google OAuth client's **Authorized JavaScript
origins**.

- **[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)** — build commands, Vercel/Netlify/Cloudflare
  steps, headers, caching, rollback and post-deploy checklist.
- **[docs/GOOGLE_SHEETS.md](docs/GOOGLE_SHEETS.md)** — Google Cloud setup and sync model.

> GitHub Pages project sites need a custom base path; use a custom domain or one of the three
> hosts above for the default build.


---

## Testing

```bash
npm test
```

150 tests across 13 files currently cover the calculation engine (monthly/annual aggregation,
savings rate with zero income, negative savings, month/year boundaries, leap years, budget
thresholds, goal progress, daily series, month-over-month comparison), currency
rounding/formatting, timezone-safe date maths, duplicate detection, CSV parsing and
round-tripping (header aliases, subcategories, missing categories, malformed rows), backup
validation/preview/merge/replace, CSV import dedupe and id-collision safety, and IndexedDB
persistence across a database close/reopen.

The Google Sheets suite uses an injected fake transport and an in-memory local store, so it never
calls Google and needs no credentials. It covers worksheet schema/header validation, serialisation
round-trips, formula-safe RAW text, merge/conflict/tombstone rules, all three migration strategies,
structure creation, incremental writes, revision conflicts, `Retry-After`/401 retry behaviour,
error redaction and token-free connection metadata. Database-backed integration tests use
`fake-indexeddb`, so `npm test` needs no browser.

The production preview is audited with Lighthouse as part of the Phase 7 polish. Every route
(dashboard, transactions, budgets, goals, monthly/annual reports, data and settings, plus the
404 page) scores **100 Accessibility, 100 Best Practices and 100 SEO in both light and dark
themes** (no performance benchmark is claimed). The audit covers heading order, accessible names,
landmarks, colour contrast, colour-independent labels, the PWA manifest and a valid `robots.txt`.
Re-run it against the deployed URL after changing the shell.

`.github/workflows/ci.yml` runs typecheck, tests, build and the deployment artifact check on every
push to `main` and every pull request.

---

## Licence

See [LICENSE](LICENSE).
