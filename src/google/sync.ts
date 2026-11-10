/**
 * Spreadsheet reading, structure management and writing.
 *
 * The app never trusts row numbers as identity: every record is matched by its
 * stable ID. Reads validate the header row; writes use `RAW` input so user
 * text cannot become a formula. Deletions are compacted with a full rewrite of
 * the affected sheet, while ordinary edits are written incrementally.
 */

import type { AppSettings } from "@/domain/types";
import { SCHEMA_VERSION, THEMES } from "@/domain/types";
import type { BackupData } from "@/data/backup";
import { EMPTY_DATA } from "@/data/backup";
import type { TableName } from "@/data/db";
import { CURRENCIES } from "@/domain/constants";
import { defaultSettings } from "@/data/defaults";
import { nowISO } from "@/lib/date";
import {
  ALL_SHEET_TITLES,
  DATA_SHEET_TITLES,
  GOOGLE_APP_NAME,
  README_ROWS,
  SHEET_TITLES,
  SHEETS_SCHEMA_VERSION,
} from "./config";
import { ConcurrentSyncError, SheetsSchemaError } from "./errors";
import { planMerge } from "./merge";
import {
  DATA_TABLE_NAMES,
  DELETED_HEADERS,
  META_HEADERS,
  SETTINGS_HEADERS,
  TABLE_SPECS,
  assertFixedHeader,
  assertHeader,
  managedRange,
  parseMetaValues,
  parseSettingsRows,
  parseTableRows,
  parseTombstoneRows,
  quoteSheet,
  serialiseMetaRows,
  serialiseRowsAny,
  serialiseSettingsRows,
  serialiseTombstoneRows,
  type SheetMeta,
} from "./schema";
import type {
  MergePlan,
  RemoteSnapshot,
  RemoteTombstone,
  SheetsTransport,
  SyncLocalStore,
  SyncOptions,
  SyncResult,
  ValueRange,
} from "./types";

type SyncRecord = { id: string; updatedAt: string } & Record<string, unknown>;

const TOMBSTONE_TTL_DAYS = 180;
const MAX_RANGES_PER_WRITE = 200;

function recordsOf(data: BackupData, table: TableName): SyncRecord[] {
  return ((data as unknown as Record<string, SyncRecord[]>)[table] ?? []) as SyncRecord[];
}

function sheetTitleFromRange(range: string): string {
  const before = range.split("!")[0] ?? "";
  return before.replace(/^'/, "").replace(/'$/, "").replace(/''/g, "'");
}

async function getValuesByTitle(
  transport: SheetsTransport,
  spreadsheetId: string,
  requests: { title: string; range: string }[],
): Promise<Map<string, ValueRange>> {
  if (requests.length === 0) return new Map();
  const results = await transport.batchGetValues(
    spreadsheetId,
    requests.map((request) => request.range),
  );
  const map = new Map<string, ValueRange>();
  results.forEach((valueRange, index) => {
    const title = valueRange.range ? sheetTitleFromRange(valueRange.range) : requests[index]?.title;
    if (title) map.set(title, valueRange);
  });
  return map;
}

function isBlankHeader(header: unknown[] | undefined): boolean {
  return !header || header.every((cell) => String(cell ?? "").trim() === "");
}

function buildRemoteSettings(parsed: ReturnType<typeof parseSettingsRows>): AppSettings | null {
  if (!parsed.updatedAt && Object.keys(parsed.values).length === 0) return null;

  const base = defaultSettings();
  const candidate = { ...base, ...parsed.values } as AppSettings;

  if (!CURRENCIES.some((currency) => currency.code === candidate.currency)) {
    candidate.currency = base.currency;
  }
  if (typeof candidate.locale !== "string" || !candidate.locale.trim()) candidate.locale = base.locale;
  if (!THEMES.includes(candidate.theme)) candidate.theme = base.theme;
  if (
    !Array.isArray(candidate.budgetThresholds) ||
    !candidate.budgetThresholds.every((value) => typeof value === "number" && Number.isFinite(value))
  ) {
    candidate.budgetThresholds = base.budgetThresholds;
  }
  if (typeof candidate.countContributionsAsExpenses !== "boolean") {
    candidate.countContributionsAsExpenses = base.countContributionsAsExpenses;
  }
  if (typeof candidate.hideTransfersFromReports !== "boolean") {
    candidate.hideTransfersFromReports = base.hideTransfersFromReports;
  }
  if (candidate.weekStartsOn !== 0 && candidate.weekStartsOn !== 1) candidate.weekStartsOn = base.weekStartsOn;
  if (typeof candidate.onboardingCompleted !== "boolean") candidate.onboardingCompleted = base.onboardingCompleted;
  if (
    candidate.approximateMonthlyIncome !== null &&
    (typeof candidate.approximateMonthlyIncome !== "number" ||
      !Number.isFinite(candidate.approximateMonthlyIncome))
  ) {
    candidate.approximateMonthlyIncome = base.approximateMonthlyIncome;
  }
  const widgetSizes = new Set(["sm", "md", "lg", "full"]);
  if (
    !Array.isArray(candidate.dashboard) ||
    !candidate.dashboard.every(
      (widget) =>
        widget &&
        typeof widget === "object" &&
        typeof widget.id === "string" &&
        typeof widget.visible === "boolean" &&
        typeof widget.order === "number" &&
        widgetSizes.has(widget.size),
    )
  ) {
    candidate.dashboard = base.dashboard;
  }

  return {
    ...candidate,
    id: "app",
    storageMode: "local",
    lastSyncedAt: null,
    createdAt: base.createdAt,
    updatedAt: parsed.updatedAt ?? base.updatedAt,
    schemaVersion: SCHEMA_VERSION,
  };
}

/**
 * Reads every worksheet without writing anything. Used both by the sync engine
 * and by the migration preview, so the preview can show exact counts before the
 * user confirms a write.
 */
export async function readRemoteSnapshot(
  transport: SheetsTransport,
  spreadsheetId: string,
): Promise<RemoteSnapshot> {
  const info = await transport.getSpreadsheet(spreadsheetId);
  const titles = info.sheets.map((sheet) => sheet.title);
  const titleSet = new Set(titles);
  const warnings: string[] = [];

  const requests: { title: string; range: string }[] = [];
  for (const table of DATA_TABLE_NAMES) {
    const title = TABLE_SPECS[table].title;
    if (titleSet.has(title)) requests.push({ title, range: `${quoteSheet(title)}!A1:Z` });
  }
  if (titleSet.has(SHEET_TITLES.settings)) {
    requests.push({ title: SHEET_TITLES.settings, range: `${quoteSheet(SHEET_TITLES.settings)}!A1:B` });
  }
  if (titleSet.has(SHEET_TITLES.meta)) {
    requests.push({ title: SHEET_TITLES.meta, range: `${quoteSheet(SHEET_TITLES.meta)}!A1:B` });
  }
  if (titleSet.has(SHEET_TITLES.deleted)) {
    requests.push({ title: SHEET_TITLES.deleted, range: `${quoteSheet(SHEET_TITLES.deleted)}!A1:C` });
  }

  const byTitle = await getValuesByTitle(transport, spreadsheetId, requests);
  const data: BackupData = { ...EMPTY_DATA };
  const rowCounts: Partial<Record<TableName, number>> = {};
  const lastRow: Partial<Record<TableName, number>> = {};
  const rowNumbers: Partial<Record<TableName, Record<string, number>>> = {};

  const metaValues = byTitle.get(SHEET_TITLES.meta)?.values;
  const parsedMeta = parseMetaValues(metaValues);
  warnings.push(...parsedMeta.warnings);
  const meta = parsedMeta.meta;
  if (meta) {
    if (meta.app !== GOOGLE_APP_NAME) {
      throw new SheetsSchemaError(
        "This spreadsheet has a _Meta sheet from a different app. Choose another spreadsheet.",
      );
    }
    if (meta.schemaVersion > SHEETS_SCHEMA_VERSION) {
      throw new SheetsSchemaError(
        "This spreadsheet was created by a newer version of budgIT. Update the app before syncing.",
      );
    }
    if (meta.schemaVersion < SHEETS_SCHEMA_VERSION) {
      warnings.push("This spreadsheet uses an older budgIT schema and will be upgraded on the next sync.");
    }
  }

  for (const table of DATA_TABLE_NAMES) {
    const title = TABLE_SPECS[table].title;
    const values = byTitle.get(title)?.values;
    if (meta && !titleSet.has(title)) {
      warnings.push(`The \"${title}\" sheet is missing and will be created on the next sync.`);
    }
    if (!values) {
      rowCounts[table] = 0;
      lastRow[table] = 0;
      rowNumbers[table] = {};
      continue;
    }
    const parsed = parseTableRows(table, values);
    (data as unknown as Record<string, unknown[]>)[table] = parsed.records;
    rowCounts[table] = parsed.records.length;
    lastRow[table] = values.length;
    rowNumbers[table] = parsed.rowNumbers;
    warnings.push(...parsed.warnings);
  }

  const settingsValues = byTitle.get(SHEET_TITLES.settings)?.values;
  const parsedSettings = parseSettingsRows(settingsValues);
  const remoteSettings = buildRemoteSettings(parsedSettings);
  data.settings = remoteSettings ? [remoteSettings] : [];
  warnings.push(...parsedSettings.warnings);

  const deletedValues = byTitle.get(SHEET_TITLES.deleted)?.values;
  const parsedTombstones = parseTombstoneRows(deletedValues);
  warnings.push(...parsedTombstones.warnings);

  return {
    spreadsheetId,
    title: info.name,
    initialized: meta !== null,
    schemaVersion: meta?.schemaVersion ?? null,
    revision: meta?.revision ?? 0,
    lastSyncedAt: meta?.lastSyncedAt ?? null,
    meta,
    data,
    tombstones: parsedTombstones.tombstones,
    sheetTitles: titles,
    rowCounts,
    lastRow,
    rowNumbers,
    deletedLastRow: deletedValues?.length ?? 0,
    warnings,
  };
}

/**
 * Creates missing worksheets, writes missing header rows and records the
 * schema/revision metadata. Idempotent: an already-correct spreadsheet is only
 * read, never rewritten.
 */
export async function ensureSpreadsheetStructure(
  transport: SheetsTransport,
  spreadsheetId: string,
): Promise<void> {
  const before = await transport.getSpreadsheet(spreadsheetId);
  const existingTitles = new Set(before.sheets.map((sheet) => sheet.title));
  const missing = ALL_SHEET_TITLES.filter((title) => !existingTitles.has(title));
  if (missing.length > 0) {
    await transport.batchUpdateSpreadsheet(
      spreadsheetId,
      missing.map((title) => ({ addSheet: { properties: { title } } })),
    );
  }

  const info = await transport.getSpreadsheet(spreadsheetId);
  const titleToId = new Map(info.sheets.map((sheet) => [sheet.title, sheet.sheetId]));

  const requests: { title: string; range: string }[] = [];
  for (const table of DATA_TABLE_NAMES) {
    const title = TABLE_SPECS[table].title;
    requests.push({ title, range: `${quoteSheet(title)}!A1:Z1` });
  }
  requests.push({ title: SHEET_TITLES.settings, range: `${quoteSheet(SHEET_TITLES.settings)}!A1:B` });
  requests.push({ title: SHEET_TITLES.meta, range: `${quoteSheet(SHEET_TITLES.meta)}!A1:B` });
  requests.push({ title: SHEET_TITLES.deleted, range: `${quoteSheet(SHEET_TITLES.deleted)}!A1:C1` });
  requests.push({ title: SHEET_TITLES.readme, range: `${quoteSheet(SHEET_TITLES.readme)}!A1:A1` });

  const byTitle = await getValuesByTitle(transport, spreadsheetId, requests);
  const valueWrites: ValueRange[] = [];
  let wroteHeader = missing.length > 0;

  for (const table of DATA_TABLE_NAMES) {
    const title = TABLE_SPECS[table].title;
    const header = byTitle.get(title)?.values?.[0];
    if (isBlankHeader(header)) {
      valueWrites.push({
        range: `${quoteSheet(title)}!A1`,
        values: [TABLE_SPECS[table].columns.map((column) => column.header)],
      });
      wroteHeader = true;
    } else if (header) {
      assertHeader(table, header);
    }
  }

  const settingsHeader = byTitle.get(SHEET_TITLES.settings)?.values?.[0];
  if (isBlankHeader(settingsHeader)) {
    valueWrites.push({
      range: `${quoteSheet(SHEET_TITLES.settings)}!A1`,
      values: [[...SETTINGS_HEADERS]],
    });
    wroteHeader = true;
  } else if (settingsHeader) {
    assertFixedHeader(SHEET_TITLES.settings, SETTINGS_HEADERS, settingsHeader);
  }

  const deletedHeader = byTitle.get(SHEET_TITLES.deleted)?.values?.[0];
  if (isBlankHeader(deletedHeader)) {
    valueWrites.push({
      range: `${quoteSheet(SHEET_TITLES.deleted)}!A1`,
      values: [[...DELETED_HEADERS]],
    });
    wroteHeader = true;
  } else if (deletedHeader) {
    assertFixedHeader(SHEET_TITLES.deleted, DELETED_HEADERS, deletedHeader);
  }

  const readmeValues = byTitle.get(SHEET_TITLES.readme)?.values;
  if (!readmeValues || readmeValues.length === 0) {
    valueWrites.push({
      range: `${quoteSheet(SHEET_TITLES.readme)}!A1:A${README_ROWS.length}`,
      values: README_ROWS.map((row) => [...row]),
    });
  }

  const metaValues = byTitle.get(SHEET_TITLES.meta)?.values;
  const parsedMeta = parseMetaValues(metaValues);
  if (parsedMeta.meta) {
    if (parsedMeta.meta.app !== GOOGLE_APP_NAME) {
      throw new SheetsSchemaError(
        "This spreadsheet has a _Meta sheet from a different app. Choose another spreadsheet.",
      );
    }
    if (parsedMeta.meta.schemaVersion > SHEETS_SCHEMA_VERSION) {
      throw new SheetsSchemaError(
        "This spreadsheet was created by a newer version of budgIT. Update the app before syncing.",
      );
    }
    if (parsedMeta.meta.schemaVersion < SHEETS_SCHEMA_VERSION) {
      const upgraded: SheetMeta = { ...parsedMeta.meta, schemaVersion: SHEETS_SCHEMA_VERSION };
      valueWrites.push({
        range: `${quoteSheet(SHEET_TITLES.meta)}!A2:B${serialiseMetaRows(upgraded).length + 1}`,
        values: serialiseMetaRows(upgraded),
      });
    }
  } else {
    const now = nowISO();
    const newMeta: SheetMeta = {
      app: GOOGLE_APP_NAME,
      schemaVersion: SHEETS_SCHEMA_VERSION,
      createdAt: now,
      revision: 0,
      lastSyncedAt: null,
    };
    if (isBlankHeader(metaValues?.[0])) {
      valueWrites.push({
        range: `${quoteSheet(SHEET_TITLES.meta)}!A1:B${serialiseMetaRows(newMeta).length + 1}`,
        values: [[...META_HEADERS], ...serialiseMetaRows(newMeta)],
      });
      wroteHeader = true;
    } else {
      valueWrites.push({
        range: `${quoteSheet(SHEET_TITLES.meta)}!A2:B${serialiseMetaRows(newMeta).length + 1}`,
        values: serialiseMetaRows(newMeta),
      });
    }
  }

  if (valueWrites.length > 0) {
    await transport.batchUpdateValues(spreadsheetId, valueWrites);
  }

  if (!wroteHeader) return;

  const formatting: unknown[] = [];
  for (const title of ALL_SHEET_TITLES) {
    const sheetId = titleToId.get(title);
    if (sheetId === undefined) continue;

    formatting.push({
      updateSheetProperties: {
        properties: { sheetId, gridProperties: { frozenRowCount: 1 } },
        fields: "gridProperties.frozenRowCount",
      },
    });
    formatting.push({
      repeatCell: {
        range: { sheetId, startRowIndex: 0, endRowIndex: 1 },
        cell: { userEnteredFormat: { textFormat: { bold: true } } },
        fields: "userEnteredFormat.textFormat.bold",
      },
    });

    const spec = TABLE_SPECS_BY_TITLE_SAFE[title];
    if (spec) {
      spec.columns.forEach((column, index) => {
        const width =
          column.key === "id"
            ? 200
            : column.key === "description" || column.key === "name" || column.key === "notes"
              ? 220
              : column.key === "amount" || column.key === "targetAmount"
                ? 110
                : 140;
        formatting.push({
          updateDimensionProperties: {
            range: { sheetId, dimension: "COLUMNS", startIndex: index, endIndex: index + 1 },
            properties: { pixelSize: width },
            fields: "pixelSize",
          },
        });
      });
    } else {
      const width = title === SHEET_TITLES.readme ? 600 : 240;
      formatting.push({
        updateDimensionProperties: {
          range: { sheetId, dimension: "COLUMNS", startIndex: 0, endIndex: 1 },
          properties: { pixelSize: width },
          fields: "pixelSize",
        },
      });
    }
  }

  if (formatting.length > 0) {
    await transport.batchUpdateSpreadsheet(spreadsheetId, formatting);
  }
}

// Local alias to avoid importing the mutable map from schema in a hot path.
const TABLE_SPECS_BY_TITLE_SAFE: Record<string, (typeof TABLE_SPECS)[keyof typeof TABLE_SPECS]> =
  Object.fromEntries(DATA_TABLE_NAMES.map((table) => [TABLE_SPECS[table].title, TABLE_SPECS[table]]));

function chunk<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size));
  }
  return chunks;
}

function tombstoneKey(tombstones: RemoteTombstone[]): string {
  return tombstones
    .map((tombstone) => `${tombstone.table}:${tombstone.id}:${tombstone.deletedAt}`)
    .sort()
    .join("|");
}

function isFreshTombstone(tombstone: RemoteTombstone): boolean {
  const timestamp = Date.parse(tombstone.deletedAt);
  if (!Number.isFinite(timestamp)) return true;
  return Date.now() - timestamp <= TOMBSTONE_TTL_DAYS * 86_400_000;
}

async function writeMetaOnly(
  transport: SheetsTransport,
  spreadsheetId: string,
  meta: SheetMeta,
): Promise<void> {
  const rows = serialiseMetaRows(meta);
  await transport.batchClearValues(spreadsheetId, [`${quoteSheet(SHEET_TITLES.meta)}!A2:B`]);
  await transport.batchUpdateValues(spreadsheetId, [
    {
      range: `${quoteSheet(SHEET_TITLES.meta)}!A2:B${rows.length + 1}`,
      values: rows,
    },
  ]);
}

/**
 * Writes a merge plan to the spreadsheet.
 *
 * - `merge` updates changed rows in place, appends new rows and rewrites a
 *   sheet only when rows were deleted (so the sheet stays compact).
 * - `push-local` replaces every managed data sheet.
 * - `pull-remote` only updates `_Meta` because the spreadsheet is the source.
 */
export async function writeRemotePlan(
  transport: SheetsTransport,
  remote: RemoteSnapshot,
  plan: MergePlan,
  options: { strategy: SyncOptions["strategy"]; syncedAt: string },
): Promise<void> {
  const spreadsheetId = remote.spreadsheetId;

  const metaValues = await transport.batchGetValues(spreadsheetId, [
    `${quoteSheet(SHEET_TITLES.meta)}!A1:B`,
  ]);
  const parsedMeta = parseMetaValues(metaValues[0]?.values);
  const currentRevision = parsedMeta.meta?.revision ?? 0;
  if (currentRevision !== remote.revision) {
    throw new ConcurrentSyncError();
  }

  const nextMeta: SheetMeta = {
    app: GOOGLE_APP_NAME,
    schemaVersion: SHEETS_SCHEMA_VERSION,
    createdAt: parsedMeta.meta?.createdAt ?? remote.meta?.createdAt ?? options.syncedAt,
    revision: currentRevision + 1,
    lastSyncedAt: options.syncedAt,
  };

  if (options.strategy === "pull-remote") {
    await writeMetaOnly(transport, spreadsheetId, nextMeta);
    return;
  }

  const clearRanges: string[] = [];
  const valueUpdates: ValueRange[] = [];

  if (options.strategy === "push-local") {
    for (const title of DATA_SHEET_TITLES) clearRanges.push(managedRange(title, 2));
    clearRanges.push(managedRange(SHEET_TITLES.deleted, 2));

    for (const table of DATA_TABLE_NAMES) {
      const records = recordsOf(plan.data, table);
      if (records.length > 0) {
        valueUpdates.push({
          range: `${quoteSheet(TABLE_SPECS[table].title)}!A2`,
          values: serialiseRowsAny(table, records),
        });
      }
    }
    valueUpdates.push({
      range: `${quoteSheet(SHEET_TITLES.settings)}!A2`,
      values: serialiseSettingsRows(plan.data.settings[0] ?? defaultSettings()),
    });
    valueUpdates.push({
      range: `${quoteSheet(SHEET_TITLES.meta)}!A2:B${serialiseMetaRows(nextMeta).length + 1}`,
      values: serialiseMetaRows(nextMeta),
    });

    await transport.batchClearValues(spreadsheetId, clearRanges);
    for (const batch of chunk(valueUpdates, MAX_RANGES_PER_WRITE)) {
      await transport.batchUpdateValues(spreadsheetId, batch);
    }
    return;
  }

  // ------------------------------ merge --------------------------------

  for (const table of DATA_TABLE_NAMES) {
    const writes = (plan.remoteWrites[table] ?? []) as unknown as SyncRecord[];
    const deletes = plan.remoteDeletes[table] ?? [];
    if (writes.length === 0 && deletes.length === 0) continue;

    const title = TABLE_SPECS[table].title;
    if (deletes.length > 0) {
      clearRanges.push(managedRange(title, 2));
      const finalRecords = recordsOf(plan.data, table);
      if (finalRecords.length > 0) {
        valueUpdates.push({
          range: `${quoteSheet(title)}!A2`,
          values: serialiseRowsAny(table, finalRecords),
        });
      }
      continue;
    }

    const rowNumbers = remote.rowNumbers[table] ?? {};
    const newRecords: SyncRecord[] = [];
    for (const record of writes) {
      const row = rowNumbers[record.id];
      if (row) {
        valueUpdates.push({
          range: managedRange(title, row, row),
          values: [serialiseRowsAny(table, [record])[0]],
        });
      } else {
        newRecords.push(record);
      }
    }
    if (newRecords.length > 0) {
      const nextRow = (remote.lastRow[table] ?? 1) + 1;
      valueUpdates.push({
        range: `${quoteSheet(title)}!A${nextRow}`,
        values: serialiseRowsAny(table, newRecords),
      });
    }
  }

  if ((plan.remoteWrites.settings?.length ?? 0) > 0) {
    clearRanges.push(managedRange(SHEET_TITLES.settings, 2));
    valueUpdates.push({
      range: `${quoteSheet(SHEET_TITLES.settings)}!A2`,
      values: serialiseSettingsRows(plan.data.settings[0] ?? defaultSettings()),
    });
  }

  // Tombstones: drop stale ones (the record was re-created/updated after the
  // deletion), prune very old markers, then add this sync's deletions.
  const finalByKey = new Map<string, SyncRecord>();
  for (const table of DATA_TABLE_NAMES) {
    for (const record of recordsOf(plan.data, table)) finalByKey.set(`${table}:${record.id}`, record);
  }
  const activeTombstones = remote.tombstones.filter((tombstone) => {
    const record = finalByKey.get(`${tombstone.table}:${tombstone.id}`);
    if (record && record.updatedAt > tombstone.deletedAt) return false;
    return isFreshTombstone(tombstone);
  });
  const newTombstones = plan.tombstones.filter(
    (tombstone) =>
      !activeTombstones.some(
        (existing) => existing.table === tombstone.table && existing.id === tombstone.id,
      ),
  );
  const allTombstones = [...activeTombstones, ...newTombstones];
  if (tombstoneKey(allTombstones) !== tombstoneKey(remote.tombstones)) {
    clearRanges.push(managedRange(SHEET_TITLES.deleted, 2));
    if (allTombstones.length > 0) {
      valueUpdates.push({
        range: `${quoteSheet(SHEET_TITLES.deleted)}!A2`,
        values: serialiseTombstoneRows(allTombstones),
      });
    }
  }

  clearRanges.push(`${quoteSheet(SHEET_TITLES.meta)}!A2:B`);
  valueUpdates.push({
    range: `${quoteSheet(SHEET_TITLES.meta)}!A2:B${serialiseMetaRows(nextMeta).length + 1}`,
    values: serialiseMetaRows(nextMeta),
  });

  if (clearRanges.length > 0) {
    await transport.batchClearValues(spreadsheetId, clearRanges);
  }
  for (const batch of chunk(valueUpdates, MAX_RANGES_PER_WRITE)) {
    await transport.batchUpdateValues(spreadsheetId, batch);
  }
}

/** Read-only preview used by the migration dialog. Never writes. */
export async function previewSync(
  transport: SheetsTransport,
  spreadsheetId: string,
  localStore: SyncLocalStore,
  options: SyncOptions,
): Promise<{ remote: RemoteSnapshot; plan: MergePlan }> {
  const remote = await readRemoteSnapshot(transport, spreadsheetId);
  const local = await localStore.readAll();
  return { remote, plan: planMerge(local, remote, options) };
}

function buildResult(plan: MergePlan, syncedAt: string): SyncResult {
  const pulled =
    plan.strategy === "push-local"
      ? 0
      : plan.strategy === "pull-remote"
        ? plan.preview.remoteOnly
        : plan.preview.remoteWins + plan.preview.remoteOnly;
  const pushed =
    plan.strategy === "pull-remote"
      ? 0
      : plan.strategy === "push-local"
        ? plan.preview.localOnly
        : plan.preview.localWins + plan.preview.localOnly;

  return {
    preview: plan.preview,
    pulled,
    pushed,
    localDeletions: plan.preview.localDeletions,
    remoteDeletions: plan.preview.remoteDeletions,
    conflicts: plan.conflicts,
    warnings: plan.warnings,
    lastSyncedAt: syncedAt,
  };
}

/**
 * Full sync entry point.
 *
 * `merge` applies pulled records to the local cache first, then writes local
 * winners to the spreadsheet. If the network fails after the local apply, the
 * next sync simply pushes again; no user data is lost.
 */
export async function syncNow(
  transport: SheetsTransport,
  spreadsheetId: string,
  localStore: SyncLocalStore,
  options: SyncOptions,
): Promise<SyncResult> {
  await ensureSpreadsheetStructure(transport, spreadsheetId);
  const remote = await readRemoteSnapshot(transport, spreadsheetId);
  const local = await localStore.readAll();
  const plan = planMerge(local, remote, options);
  const syncedAt = nowISO();

  if (options.strategy === "pull-remote") {
    await localStore.replaceAll(plan.data);
    await writeRemotePlan(transport, remote, plan, { strategy: options.strategy, syncedAt });
    await localStore.setLastSyncedAt(syncedAt);
    return buildResult(plan, syncedAt);
  }

  if (options.strategy === "merge") {
    await localStore.applyPlan(plan);
  }

  await writeRemotePlan(transport, remote, plan, { strategy: options.strategy, syncedAt });
  await localStore.setLastSyncedAt(syncedAt);
  return buildResult(plan, syncedAt);
}

/** Used by the "erase everything" flow in cloud mode. */
export async function clearRemoteData(
  transport: SheetsTransport,
  spreadsheetId: string,
): Promise<void> {
  const info = await transport.getSpreadsheet(spreadsheetId);
  const titles = new Set(info.sheets.map((sheet) => sheet.title));
  const ranges: string[] = [];
  for (const title of DATA_SHEET_TITLES) {
    if (titles.has(title)) ranges.push(managedRange(title, 2));
  }
  if (titles.has(SHEET_TITLES.deleted)) ranges.push(managedRange(SHEET_TITLES.deleted, 2));
  if (ranges.length > 0) await transport.batchClearValues(spreadsheetId, ranges);

  if (titles.has(SHEET_TITLES.meta)) {
    const metaValues = await transport.batchGetValues(spreadsheetId, [
      `${quoteSheet(SHEET_TITLES.meta)}!A1:B`,
    ]);
    const parsed = parseMetaValues(metaValues[0]?.values);
    if (parsed.meta) {
      const next: SheetMeta = {
        ...parsed.meta,
        revision: parsed.meta.revision + 1,
        lastSyncedAt: nowISO(),
      };
      await writeMetaOnly(transport, spreadsheetId, next);
    }
  }
}
