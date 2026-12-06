# budgIT — Personal Budget, Expense & Savings Tracker

A modern, privacy-first personal finance tracker. Record income and expenses, plan monthly
budgets, fund savings goals, and read your money back through interactive dashboards and
monthly/annual reports.

Everything is **local-first**: your financial data lives in your own browser (IndexedDB). There is
no backend, no account, no cloud dependency and no analytics on your data. Backups are portable
JSON files that you control.

> The original product specification this project was built against lives in
> [`docs/SPEC.md`](docs/SPEC.md). It is kept for historical context; the current app is strictly
> local-first and does not include the optional cloud-storage mode described there.

---

## Status

| Phase | Scope | State |
| ----- | ----- | ----- |
| 1 | Repository inspection & implementation plan | ✅ |
| 2 | Financial data model, calculation rules, storage abstraction | ✅ |
| 3 | Responsive dashboard, navigation, transactions, budgets, savings goals | ✅ |
| 4 | Interactive charts, monthly & annual reports | ✅ |
| 5 | Local persistence hardening, import/export, backup/restore | ✅ previewed restore, automatic folder backups, AES-256-GCM, Excel export, CSV dedupe, offline shell |
| 6 | Cloud storage integration | ➖ removed — budgIT is local-only |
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

No environment variables or external accounts are required. budgIT builds and runs entirely in the
browser.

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
│   └── demo.ts        # Optional, clearly-labelled, removable demo data
├── state/             # Zustand stores + Dexie live-query hooks
├── components/        # ui/ (primitives), layout/, charts/, dashboard/, ...
├── pages/             # Route-level screens
└── test/              # Vitest setup
```

`public/sw.js` is a dependency-free service worker that caches the app shell in production builds,
and `public/manifest.webmanifest` (with PNG install icons) makes the app installable. Vite copies
both verbatim. The build also emits `404.html`, `200.html` and `.nojekyll` for static hosts that
need an SPA fallback.

**Separation of concerns:** UI components never talk to Dexie directly. Pages depend on hooks in
`state/`, hooks depend on `data/repositories`, and all arithmetic comes from
`domain/calculations`.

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

- **Storage** uses IndexedDB (Dexie). `localStorage` is only used for small UI preferences (for
  example the last backup timestamp and automatic-backup settings) and never holds financial
  records.
- **No telemetry.** Nothing is sent to analytics or logging services.
- Local data lives in one browser profile on one device — the UI says so plainly, and provides
  JSON export/import plus CSV as a portable backup that is never locked into the app.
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
- Browser storage is **not** automatically encrypted; the app does not claim otherwise. Encrypted
  JSON backups are available for sensitive copies.
- "Erase" on the **Data & Storage** page restores default categories, payment methods and settings
  afterwards.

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

Deploy only the generated `dist/` folder, serve it over HTTPS, and configure an SPA fallback.

- **[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)** — build commands, Vercel/Netlify/Cloudflare
  steps, headers, caching, rollback and post-deploy checklist.
- **[docs/BACKUP_RECOVERY.md](docs/BACKUP_RECOVERY.md)** — backup, restore, encryption and recovery.

> GitHub Pages project sites need a custom base path; use a custom domain or one of the three
> hosts above for the default build.


---

## Testing

```bash
npm test
```

120 tests across 11 files currently cover the calculation engine (monthly/annual aggregation,
savings rate with zero income, negative savings, month/year boundaries, leap years, budget
thresholds, goal progress, daily series, month-over-month comparison), currency
rounding/formatting, timezone-safe date maths, duplicate detection, CSV parsing and
round-tripping (header aliases, subcategories, missing categories, malformed rows), backup
validation/preview/merge/replace, duplicate handling, encrypted-backup crypto, Excel workbook
generation, automatic backup scheduling, CSV import dedupe and id-collision safety, and IndexedDB
persistence across a database close/reopen. Database-backed integration tests use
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
