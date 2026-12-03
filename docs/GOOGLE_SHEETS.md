# Google Sheets sync — setup and how it works

budgIT can mirror your local data into a Google Sheets spreadsheet that you own. It is
**optional**, uses **free Google APIs**, and needs **no backend**. Local IndexedDB remains the
fast, offline-capable cache; the spreadsheet is the cloud copy.

If you do not configure Google, the app still works completely in local-only mode.

---

## 1. What you need

- A Google account.
- A Google Cloud project (the free tier is enough).
- A static HTTPS host for production (Vercel, Netlify, Cloudflare Pages, or any static file host).
  `localhost` works for development.

You do **not** need a paid server, a database, a client secret, or a refresh-token service.

---

## 2. Create the OAuth client

1. Open [Google Cloud Console](https://console.cloud.google.com/) and create or select a project.
2. Go to **APIs & Services → Library** and enable:
   - **Google Sheets API**
   - **Google Drive API**
3. Go to **APIs & Services → OAuth consent screen**:
   - Choose **External** (unless you have a Google Workspace organisation).
   - Add an app name (for example `budgIT`), your support email and developer contact email.
   - Add the scopes:
     - `openid`
     - `email`
     - `profile`
     - `https://www.googleapis.com/auth/drive.file`
   - While the app is in **Testing**, add your Google account under **Test users**.
   - For public use, publish the app. Google may show an “unverified app” warning because
     `drive.file` is a sensitive scope; that warning is expected until Google verifies the app.
4. Go to **APIs & Services → Credentials → Create credentials → OAuth client ID**:
   - Application type: **Web application**.
   - **Authorized JavaScript origins** (no redirect URI is needed):
     - `http://localhost:5173`
     - `http://127.0.0.1:5173`
     - your production origin, for example `https://budgit.example.com`
5. Copy the **client ID**. It looks like
   `1234567890-abcdefghijklmnop.apps.googleusercontent.com`.

> Do not create or paste a client secret. budgIT never uses one.

---

## 3. Configure the app

Create `.env.local` in the project root:

```dotenv
VITE_GOOGLE_CLIENT_ID=your-client-id.apps.googleusercontent.com
```

Restart the dev server:

```bash
npm run dev
```

For production, add `VITE_GOOGLE_CLIENT_ID` in your host’s environment-variable settings and
redeploy. Vite embeds it at build time. This value is public by design.

`VITE_GOOGLE_API_KEY` is reserved for a future Google Picker integration and is not required by the
current build.

---

## 4. Connect from the app

1. Open **Data & Storage**.
2. In **Google Sheets sync**, click **Connect Google Sheets**.
3. Sign in and grant access.
4. Choose one of:
   - **Create a new spreadsheet** — budgIT creates the workbook, tabs and headers in your Drive.
   - **Select an existing budgIT spreadsheet** — the app lists spreadsheets it created.
   - **Paste a Google Sheets link or ID** — works for app-created sheets. Google’s `drive.file`
     scope does not let budgIT open arbitrary spreadsheets that it never created or that you never
     picked through the app.
5. Review the migration preview: local count, spreadsheet count, records to pull/push, conflicts,
   deletions and warnings.
6. Choose a strategy:
   - **Merge both (recommended)** — newest edit wins, deletions are respected, genuine conflicts
     are reported.
   - **Replace the spreadsheet with this device** — destructive to the spreadsheet’s budgIT data.
   - **Replace this device with the spreadsheet** — destructive to local data.
7. Destructive strategies require a checkbox confirmation, and you can download a JSON backup
   first.
8. Click **Connect & sync**.

After that, changes are synced automatically (debounced) while the app is open. You can also use
**Sync now**, **Change spreadsheet**, **Open sheet**, and **Disconnect** from the same card.

---

## 5. Spreadsheet structure

The workbook contains these tabs:

| Tab | Contents |
| --- | --- |
| `README` | Short explanation for anyone opening the sheet |
| `Categories` | Income, expense, savings and investment categories |
| `Payment Methods` | Cash, cards, UPI, bank accounts, … |
| `Transactions` | Every income/expense/contribution/transfer |
| `Monthly Budgets` | Overall monthly limit and savings target |
| `Category Budgets` | Per-category monthly limits |
| `Savings Goals` | Goal targets and status |
| `Goal Contributions` | Money added to each goal |
| `Recurring Rules` | Templates used to generate monthly transactions |
| `Settings` | User preferences that travel between devices |
| `_Meta` | Schema version, revision and last sync time |
| `_Deleted` | Deletion markers (tombstones) |

Rules:

- The first column of every data tab is the **stable record ID**. Row numbers are never used as
  identity.
- Do not rename, reorder or delete the managed columns. The app validates the header row before
  reading or writing and fails loudly rather than corrupting data.
- Extra columns added **after** the managed columns are allowed and left untouched.
- Add, edit and delete records in the app, not by hand. Hand edits are read on the next pull, but
  they bypass validation and can create confusing conflicts.
- Values are written with Google Sheets `RAW` input, so text such as `=SUM(A1:A2)` is stored as
  text and is not evaluated as a formula.
- `storageMode` and `lastSyncedAt` are device-local and are deliberately **not** written to the
  `Settings` tab.

---

## 6. How synchronization works

- **Local first.** Every page reads from IndexedDB. A write updates the local cache first, then a
  debounced background sync (about 1.5 seconds) mirrors it.
- **Read → merge → write.** The engine reads the spreadsheet, merges it with local data, applies
  remote changes locally, then writes only the changed rows. A full sheet rewrite happens only for
  deletions or an explicit replacement strategy.
- **Newest edit wins.** Records are compared by `updatedAt`. Exact ties prefer the spreadsheet
  copy. If both sides changed since the last sync, the conflict is reported in the UI with the
  resolution that was chosen.
- **Deletions.** `_Deleted` stores tombstones. A row missing locally but present remotely is
  treated as a local deletion only if its `updatedAt` is not newer than the last successful sync.
  Tombstones older than 180 days are pruned.
- **Optimistic concurrency.** `_Meta.revision` is checked before writing. If another device wrote
  in the meantime, the sync retries instead of overwriting it.
- **Retries.** Transient network failures, HTTP 429 and 5xx responses are retried with exponential
  backoff. `Retry-After` is honoured.
- **Authentication recovery.** A 401 invalidates the cached token and retries once. If Google needs
  interaction, the app shows **Reconnect & sync** instead of opening a popup in the background.
- **Failure safety.** Local data is applied only after the remote snapshot is read. If the network
  fails during the push, the next sync simply pushes again; no local data is lost.

---

## 7. Privacy and security

- There is **no backend** and **no client secret**. The app uses Google Identity Services’ browser
  token model.
- The access token is held **in memory only**. It is never written to `localStorage`,
  IndexedDB, the URL or logs. Only non-sensitive connection metadata is saved on the device:
  spreadsheet ID, name and URL, account email/name, and connection time.
- The app requests only `openid`, `email`, `profile` and
  `https://www.googleapis.com/auth/drive.file`.
- `drive.file` is intentionally narrow: budgIT can access only spreadsheets it created or that you
  explicitly picked through the app. It cannot browse the rest of your Drive.
- No financial data is sent to analytics or logging services. Errors shown in the UI redact
  token-like strings.
- **Disconnect** revokes the app’s Google access and stops syncing. The spreadsheet stays in your
  Drive.
- **Erase all data** in cloud mode clears the spreadsheet’s budgIT rows, erases the local database,
  and disconnects Google. If the spreadsheet cannot be reached, nothing is erased.
- Remember that a Google Sheet is subject to your Google account, sharing settings and Google’s
  security. Anyone you share it with can read it. Download a JSON backup for an independent copy.

---

## 8. Limitations

- The app must be open for background sync. There is no server watching the sheet.
- Only spreadsheets created by budgIT are guaranteed to open with `drive.file`. Use **Create a new
  spreadsheet** if pasting an arbitrary sheet is refused.
- Conflicts resolve by newest `updatedAt` (last-write-wins with a tie-break). There is no manual
  per-field merge UI.
- Device clocks that are far apart can affect “newest wins”. Keep automatic time on.
- Free Google API quotas apply. Rate-limit errors are shown and retried.
- Real-time collaboration while two devices edit the same record simultaneously is not supported;
  the conflict list tells you which copy won.

---

## 9. Hosting

The app is a static single-page app:

```bash
npm ci
npm run typecheck
npm test
npm run build
npm run check:deploy
```

Deploy only the generated `dist/` folder. Repository configs are included for the main free hosts:

- **Vercel**: `vercel.json`; build `npm run build`; output `dist`. Add
  `VITE_GOOGLE_CLIENT_ID` in Project Settings → Environment Variables.
- **Netlify**: `netlify.toml`; build `npm run build`; publish `dist`. Add the env var in Site
  settings.
- **Cloudflare Pages**: build `npm run build`; output `dist`; add the env var in Settings.
  `public/_redirects` and `public/_headers` are copied into the build.
- **Any static host**: upload `dist/`; configure an SPA fallback to `index.html` and HTTPS.

See [DEPLOYMENT.md](DEPLOYMENT.md) for the full command list, host steps, security headers,
caching, rollback and post-deploy checklist.

Then add the exact production origin (scheme + host, no trailing slash, no path) to the OAuth
client’s **Authorized JavaScript origins**. `origin_mismatch` means this step is missing or the
origin does not match exactly.

`npm run preview -- --port 4173 --strictPort` runs the production build locally for a final check.
If you test OAuth against the preview URL, add `http://localhost:4173` to the allowed origins too.

---

## 10. Troubleshooting

| Symptom | Fix |
| --- | --- |
| “Google sign-in is not configured” | Add `VITE_GOOGLE_CLIENT_ID` to `.env.local` or the host dashboard and restart/redeploy. |
| `origin_mismatch` / “not configured for this site” | Add the exact origin to Authorized JavaScript origins. `http://localhost:5173` and `https://example.com` are different origins. |
| `access_denied` | The user declined the consent screen. Retry and grant the requested scopes. While in Testing, make sure the account is a Test user. |
| “Google sign-in is still loading” | The GIS script is still loading or blocked. Check the network/content blocker and try again. |
| “Google’s free API quota was reached” | Wait a minute; the app retries transient limits automatically. |
| “The spreadsheet was not found” | The sheet was deleted or access was removed. Reconnect and choose another sheet. |
| “The ‘Transactions’ sheet has an unexpected header row” | Restore the original headers, or create a new budgIT spreadsheet. |
| “Google only lets budgIT open spreadsheets it created” when pasting | Create a new spreadsheet from the dialog instead. |
| Sync says “Reconnect & sync” | The token expired and silent renewal needs a click. Click the button and sign in again. |
| The sheet has a `_Meta` sheet from another app | Choose/create a budgIT spreadsheet; budgIT will not touch another app’s workbook. |

---

## 11. Testing

The automated suite uses an injected fake Sheets transport and an in-memory local store, so
`npm test` never calls Google and needs no credentials. It covers schema/header validation,
merge and conflict rules, tombstones, all three migration strategies, structure creation,
incremental writes, revision conflicts, retries, error mapping and connection metadata.

A real end-to-end OAuth/Sheets check requires a real client ID and a Google account. Do that
against `http://localhost:5173` first, using a dedicated test spreadsheet.
