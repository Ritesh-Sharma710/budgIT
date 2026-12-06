# Backup, recovery & encryption

budgIT is local-first: your financial records live in IndexedDB in this browser. A backup is the
only copy that survives clearing site data, changing browsers, reinstalling the operating system,
or losing the device. This document explains every backup path and what happens when something
goes wrong.

There is no backend and no cloud storage requirement. Google Sheets sync remains optional and
separate from these local backups.

---

## 1. Where the controls live

Open **Settings → Backup**. The page shows:

- the last backup timestamp and result;
- the current destination (a folder you chose, or a normal browser download);
- whether automatic backups are on and when the next one is due;
- **Create backup**, **Restore backup** and **Export Excel** actions;
- the automatic-backup schedule and folder connection;
- a reminder when there has been no backup for a week.

The existing **Data & Storage** page still offers a quick JSON download and restore. It links to
the richer Backup section for encryption, automatic backups and Excel export.

---

## 2. Manual JSON backup

**Create backup** builds one complete JSON document containing:

- transactions;
- categories and payment methods;
- monthly and category budgets;
- savings goals and goal contributions;
- recurring rules;
- app settings and dashboard preferences.

The file includes:

| Field | Meaning |
| --- | --- |
| `app` | Always `"budgIT"` for files created by this app. |
| `schemaVersion` | Data schema version. Newer versions are refused safely. |
| `exportedAt` | ISO timestamp of the export. |
| `counts` | Record count per table, useful for a quick sanity check. |
| `integrity` | FNV-1a 64-bit checksum of the logical data. |
| `data` | Every table and record. |

The checksum is not a security feature. It catches truncated downloads and accidental edits.
Encrypted backups get stronger protection from AES-GCM's authentication tag.

### Where the file goes

- **Download a file** works in every browser. The browser decides where to save it; you can choose
  a location in the save dialog.
- **Save to a folder** uses the File System Access API. The browser asks for explicit read/write
  permission the first time, and may ask again after a restart or when the permission is revoked.
  The folder handle is remembered, but the app never assumes permanent access.

---

## 3. Automatic backups

Automatic backups are off by default. Turn them on in **Settings → Backup** and choose:

- **How often** — every 6 hours, every 12 hours, daily, every 3 days or weekly;
- **Where** — a connected folder, or the browser download fallback.

The app also reacts to significant data changes. A change schedules a debounced check (about two
minutes later), but never more often than once every five minutes. Periodic checks run in the
background while the app is open. A backup is skipped when:

- the same data was already backed up (identical checksum);
- the configured interval has not elapsed;
- another backup is already running;
- automatic backups are off.

This prevents redundant writes. A failed write never deletes or changes your existing records.
The last error is shown in the Backup section, and the next successful backup clears it.

### Folder permission failures

The File System Access API requires a user gesture and explicit permission. If permission is
missing or revoked, automatic backups stop and the status becomes **Folder permission needed**.
Use **Change folder** to reconnect, or switch to **Download a file** for the manual fallback.
Private browsing, embedded webviews and non-Chromium browsers may not support folder access at
all; the app detects this and offers download-only backups.

### Interrupted writes

When the browser supports it, the backup is written to a temporary `.part` file and moved into
place, so an interrupted write does not leave a half-written file under the final name. If the
move API is unavailable, the final file is written directly; the integrity checksum catches a
partial file on restore. In either case the app reports the failure and keeps the previous
successful backup status.

---

## 4. Encrypted backups (AES-256-GCM)

Encryption is optional and applies to manual **Create backup** files. Automatic backups are plain
JSON because storing a password for unattended use would defeat the purpose.

When encryption is enabled:

- the password is stretched with **PBKDF2-SHA-256** and a fresh 16-byte random salt;
- a 256-bit AES key is derived with 310,000 iterations;
- every file gets a unique 96-bit (12-byte) random IV;
- the payload is encrypted with **AES-256-GCM**, which authenticates the ciphertext;
- the password and derived key are never written to disk, IndexedDB, localStorage or the file.

The encrypted envelope is still JSON, so it can be stored and transferred like any other backup.
It contains only the KDF parameters, salt, IV, ciphertext and a timestamp.

> **Losing the password means the encrypted backup cannot be recovered.** There is no reset,
> recovery key or support override. Keep a second copy with a different password, or an
> unencrypted copy in a safe place, if the data matters.

### Wrong password or corrupted file

Restore asks for the password and decrypts entirely in memory. AES-GCM verifies the authentication
tag before the app parses or previews anything. A wrong password, a modified ciphertext or a
truncated file fails with a clear message and **nothing is written**.

---

## 5. Restore workflow

1. Choose **Restore backup** and pick a `.json` file (plain or encrypted).
2. Encrypted files ask for the password. The app decrypts and verifies the authentication tag.
3. The file is validated before the database is touched:
   - `data` must be an object with array sections;
   - transactions must have valid required fields and dates;
   - the schema version must not be newer than this app;
   - the integrity checksum must match when present.
4. A preview shows new records, existing records, conflicts and likely duplicate transactions.
5. Choose a strategy:
   - **Merge** keeps current records, adds new ids, and keeps the newer copy when the same id
     exists. Transactions that match an existing record's duplicate signature under a different
     id are skipped.
   - **Replace everything** deletes local records first and loads the file exactly as backed up.
     This is destructive and requires an explicit confirmation checkbox. Download a copy of the
     current data first.
6. Only after confirmation does the app write in a single IndexedDB transaction.

### Duplicate records

Transactions carry a deterministic duplicate signature (`dedupeHash`). On merge, an incoming
transaction with the same signature as an existing transaction is skipped even if its id differs.
This prevents re-importing the same bank statement twice. Replace does not deduplicate because it
is explicitly restoring the file as-is.

### Conflicts

When the same record id exists locally and in the backup with different `updatedAt` timestamps,
merge uses last-write-wins. The preview reports how many conflicts exist. Replace ignores local
copies entirely.

### Incompatible versions

A backup with a newer `schemaVersion` is refused with an "update the app first" message. Older
backups are accepted; missing sections are left untouched and reported as warnings.

### Corruption and partial downloads

A missing or mismatched integrity checksum fails validation. An encrypted file with a broken
authentication tag fails decryption. Neither case writes to the database.

---

## 6. Excel export

**Export Excel** creates a standard `.xlsx` workbook for a month or a year. It contains:

- **Summary** — period, income, expenses, savings, investments, transfers, net savings and savings
  rate;
- **Transactions** — date, description, type, category, subcategory, payment method, amount, tags
  and notes;
- **Category breakdown** — category, type, transaction count and total.

Excel files are plain spreadsheets. They are **not encrypted** and must not be treated as a secure
backup of sensitive data. Use an encrypted JSON backup for that.

---

## 7. Browser support and failure modes

| Situation | What happens |
| --- | --- |
| Chromium browser with folder access | Folder backups work after explicit permission. |
| Firefox / Safari / older browsers | Folder access is unavailable; download fallback is offered. |
| Permission revoked or folder moved | Status shows **Folder permission needed**; reconnect or download. |
| Private browsing / storage blocked | IndexedDB may be unavailable; the app reports the failure and keeps working when storage returns. |
| Disk full or write interrupted | The write fails, the error is shown, and the previous backup status is preserved. |
| Wrong encryption password | AES-GCM authentication fails; nothing is restored. |
| Encrypted file edited or truncated | Authentication fails; nothing is restored. |
| Backup from a newer app version | Refused with an update message. |
| Duplicate transactions in a merge | Skipped and counted; replace keeps them. |

---

## 8. Privacy notes

- Backups are created entirely in the browser.
- No backup content, password or derived key is sent anywhere.
- Automatic-backup configuration and status are stored in localStorage; they contain no financial
  records.
- The chosen folder handle is stored in a separate IndexedDB database (`budgit-settings`) so the
  financial database schema stays unchanged.
- Clearing site data removes IndexedDB, localStorage and the remembered folder handle. Keep a
  backup outside the browser.

---

## 9. Verification commands

```bash
npm run typecheck
npm test
npm run build
npm run check:deploy
```

The test suite covers encryption round-trips, wrong passwords, tampered ciphertext, checksum
mismatches, duplicate handling, Excel workbook generation, backup reminders and redundant-backup
skips.
