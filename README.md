# budgIT — Personal Budget, Expense & Savings Tracker

A modern, privacy-first personal finance tracker. Record income and expenses, plan monthly
budgets, fund savings goals, and read your money back through interactive dashboards and
monthly/annual reports.

Everything is **local-first**: your financial data lives in your own browser (IndexedDB) and is
never uploaded anywhere unless you explicitly choose the Google Sheets storage mode (coming in
Phase 6). There is no account, no backend and no analytics on your data.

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
| 5 | Local persistence hardening, import/export, backup/restore | ✅ previewed backup restore, CSV dedupe, offline shell |
| 6 | Google OAuth + Google Sheets sync | ⏳ not started (by request) |
| 7 | Testing, accessibility, responsive polish, docs | 🚧 ongoing |

Authentication is intentionally **not** implemented yet, per the project owner's instruction.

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

Requires **Node 20.11+** (Node 24 recommended).

```bash
npm install
npm run dev        # http://localhost:5173
```

Other scripts:

```bash
npm run build      # typecheck + production bundle
npm run preview    # preview the production build
npm run typecheck  # tsc project references, no emit
npm test           # run the unit test suite once
npm run test:watch # watch mode
```

No environment variables are required for local mode. Google Sheets credentials (Phase 6) will be
documented here when implemented.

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
│   ├── download.ts    # Blob download helper for backups/CSV
│   ├── prefs.ts       # Tiny localStorage preferences (never financial data)
│   └── utils.ts       # cn(), misc
├── data/              # Persistence — the only layer that touches storage
│   ├── db.ts          # Dexie / IndexedDB schema
│   ├── repositories.ts# Typed CRUD per entity
│   ├── backup.ts      # Export / validate / preview / import / erase
│   ├── csv.ts         # Pure CSV parse & serialise
│   ├── csv-import.ts  # DB-aware preview, dedupe and atomic CSV writes
│   ├── table-meta.ts  # Human labels for backup tables
│   ├── demo.ts        # Optional, clearly-labelled, removable demo data
│   └── storage/       # StorageAdapter abstraction (local now, Sheets later)
├── state/             # Zustand stores + Dexie live-query hooks
├── components/        # ui/ (primitives), layout/, charts/, dashboard/, ...
├── pages/             # Route-level screens
└── test/              # Vitest setup
```

`public/sw.js` is a dependency-free service worker that caches the app shell in production builds,
and `public/manifest.webmanifest` makes the app installable. Vite copies both verbatim.

**Separation of concerns:** UI components never talk to Dexie or the network directly. Pages
depend on hooks in `state/`, hooks depend on `data/repositories`, and all arithmetic comes from
`domain/calculations`. That makes the numbers unit-testable and keeps a future Google Sheets
adapter a drop-in replacement behind the same vocabulary.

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
  (for example the last backup timestamp) and never holds financial records.
- Nothing is uploaded. There is no telemetry.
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
- Browser storage is **not** automatically encrypted; the app does not claim otherwise.
- "Erase all local data" is on the **Data & Storage** page and restores default categories,
  payment methods and settings afterwards.

---

## Testing

```bash
npm test
```

99 tests across 7 files currently cover the calculation engine (monthly/annual aggregation,
savings rate with zero income, negative savings, month/year boundaries, leap years, budget
thresholds, goal progress, daily series, month-over-month comparison), currency
rounding/formatting, timezone-safe date maths, duplicate detection, CSV parsing and
round-tripping (header aliases, subcategories, missing categories, malformed rows), backup
validation/preview/merge/replace, CSV import dedupe and id-collision safety, and IndexedDB
persistence across a database close/reopen. Database-backed integration tests use
`fake-indexeddb`, so `npm test` needs no browser.

---

## Licence

See [LICENSE](LICENSE).
