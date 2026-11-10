/**
 * The Google Sheets data contract.
 *
 * Each record type maps to a worksheet with a fixed, human-readable header
 * row. Stable record IDs live in the first column; row numbers are never used
 * as identity. The header order is validated before any read or write so a
 * renamed/reordered column fails loudly instead of corrupting data.
 *
 * Strings are written with `valueInputOption=RAW`, so a description such as
 * `=SUM(A1:A2)` is stored as text, never evaluated as a formula.
 */

import type { AppSettings } from "@/domain/types";
import {
  CATEGORY_TYPES,
  GOAL_STATUSES,
  SCHEMA_VERSION,
  TRANSACTION_TYPES,
} from "@/domain/types";
import type { TableName } from "@/data/db";
import { TABLES } from "@/data/db";
import { isValidISODate, isValidMonthKey, nowISO } from "@/lib/date";
import { SHEET_TITLES } from "./config";
import { SheetsSchemaError } from "./errors";
import type { RemoteTombstone, TableRecordMap } from "./types";

export type DataTableName = Exclude<TableName, "settings">;

export type ColumnType =
  | "string"
  | "nullable-string"
  | "date"
  | "nullable-date"
  | "number"
  | "nullable-number"
  | "boolean"
  | "json";

export interface ColumnSpec {
  key: string;
  header: string;
  type: ColumnType;
}

export interface TableSpec {
  title: string;
  columns: ColumnSpec[];
}

const col = (key: string, header: string, type: ColumnType): ColumnSpec => ({ key, header, type });

export const TABLE_SPECS: Record<DataTableName, TableSpec> = {
  categories: {
    title: SHEET_TITLES.categories,
    columns: [
      col("id", "ID", "string"),
      col("name", "Name", "string"),
      col("type", "Type", "string"),
      col("parentId", "Parent ID", "nullable-string"),
      col("icon", "Icon", "nullable-string"),
      col("color", "Color", "nullable-string"),
      col("isSystem", "System", "boolean"),
      col("archivedAt", "Archived At", "nullable-string"),
      col("order", "Order", "number"),
      col("createdAt", "Created At", "string"),
      col("updatedAt", "Updated At", "string"),
      col("schemaVersion", "Schema Version", "number"),
    ],
  },
  paymentMethods: {
    title: SHEET_TITLES.paymentMethods,
    columns: [
      col("id", "ID", "string"),
      col("name", "Name", "string"),
      col("isSystem", "System", "boolean"),
      col("archivedAt", "Archived At", "nullable-string"),
      col("createdAt", "Created At", "string"),
      col("updatedAt", "Updated At", "string"),
      col("schemaVersion", "Schema Version", "number"),
    ],
  },
  transactions: {
    title: SHEET_TITLES.transactions,
    columns: [
      col("id", "ID", "string"),
      col("date", "Date", "date"),
      col("description", "Description", "string"),
      col("amount", "Amount", "number"),
      col("type", "Type", "string"),
      col("categoryId", "Category ID", "string"),
      col("subcategoryId", "Subcategory ID", "nullable-string"),
      col("paymentMethodId", "Payment Method ID", "string"),
      col("tags", "Tags", "json"),
      col("notes", "Notes", "nullable-string"),
      col("recurringId", "Recurring ID", "nullable-string"),
      col("source", "Source", "nullable-string"),
      col("dedupeHash", "Dedupe Hash", "nullable-string"),
      col("createdAt", "Created At", "string"),
      col("updatedAt", "Updated At", "string"),
      col("schemaVersion", "Schema Version", "number"),
    ],
  },
  budgets: {
    title: SHEET_TITLES.budgets,
    columns: [
      col("id", "ID", "string"),
      col("month", "Month", "string"),
      col("overallLimit", "Overall Limit", "nullable-number"),
      col("savingsTarget", "Savings Target", "nullable-number"),
      col("notes", "Notes", "nullable-string"),
      col("createdAt", "Created At", "string"),
      col("updatedAt", "Updated At", "string"),
      col("schemaVersion", "Schema Version", "number"),
    ],
  },
  categoryBudgets: {
    title: SHEET_TITLES.categoryBudgets,
    columns: [
      col("id", "ID", "string"),
      col("month", "Month", "string"),
      col("categoryId", "Category ID", "string"),
      col("amount", "Amount", "number"),
      col("createdAt", "Created At", "string"),
      col("updatedAt", "Updated At", "string"),
      col("schemaVersion", "Schema Version", "number"),
    ],
  },
  goals: {
    title: SHEET_TITLES.goals,
    columns: [
      col("id", "ID", "string"),
      col("name", "Name", "string"),
      col("targetAmount", "Target Amount", "number"),
      col("initialAmount", "Initial Amount", "number"),
      col("targetDate", "Target Date", "nullable-date"),
      col("icon", "Icon", "nullable-string"),
      col("color", "Color", "nullable-string"),
      col("notes", "Notes", "nullable-string"),
      col("status", "Status", "string"),
      col("linkedCategoryId", "Linked Category ID", "nullable-string"),
      col("createdAt", "Created At", "string"),
      col("updatedAt", "Updated At", "string"),
      col("schemaVersion", "Schema Version", "number"),
    ],
  },
  goalContributions: {
    title: SHEET_TITLES.goalContributions,
    columns: [
      col("id", "ID", "string"),
      col("goalId", "Goal ID", "string"),
      col("date", "Date", "date"),
      col("amount", "Amount", "number"),
      col("notes", "Notes", "nullable-string"),
      col("transactionId", "Transaction ID", "nullable-string"),
      col("createdAt", "Created At", "string"),
      col("updatedAt", "Updated At", "string"),
      col("schemaVersion", "Schema Version", "number"),
    ],
  },
  recurring: {
    title: SHEET_TITLES.recurring,
    columns: [
      col("id", "ID", "string"),
      col("description", "Description", "string"),
      col("amount", "Amount", "number"),
      col("type", "Type", "string"),
      col("categoryId", "Category ID", "string"),
      col("paymentMethodId", "Payment Method ID", "string"),
      col("frequency", "Frequency", "string"),
      col("anchor", "Anchor", "number"),
      col("startDate", "Start Date", "date"),
      col("endDate", "End Date", "nullable-date"),
      col("lastRunMonth", "Last Run Month", "nullable-string"),
      col("active", "Active", "boolean"),
      col("notes", "Notes", "nullable-string"),
      col("createdAt", "Created At", "string"),
      col("updatedAt", "Updated At", "string"),
      col("schemaVersion", "Schema Version", "number"),
    ],
  },
};

export const DATA_TABLE_NAMES: DataTableName[] = [
  "categories",
  "paymentMethods",
  "transactions",
  "budgets",
  "categoryBudgets",
  "goals",
  "goalContributions",
  "recurring",
];

export const SETTINGS_HEADERS = ["Key", "Value"] as const;
export const META_HEADERS = ["Key", "Value"] as const;
export const DELETED_HEADERS = ["Table", "ID", "Deleted At"] as const;

export const SETTINGS_UPDATED_AT_KEY = "__updatedAt";

/**
 * Settings that belong to the user's data and therefore travel between
 * devices. `storageMode` and `lastSyncedAt` are device-local on purpose:
 * switching one device to local-only must not disconnect every other device.
 */
export const SYNCED_SETTING_KEYS = [
  "currency",
  "locale",
  "theme",
  "budgetThresholds",
  "countContributionsAsExpenses",
  "hideTransfersFromReports",
  "weekStartsOn",
  "onboardingCompleted",
  "approximateMonthlyIncome",
  "dashboard",
] as const satisfies readonly (keyof AppSettings)[];

export type SyncedSettingKey = (typeof SYNCED_SETTING_KEYS)[number];

/* -------------------------------------------------------------------------- */
/* A1 helpers                                                                  */
/* -------------------------------------------------------------------------- */

export function quoteSheet(title: string): string {
  return `'${title.replace(/'/g, "''")}'`;
}

export function columnLetter(index: number): string {
  let n = index;
  let out = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

/** Range covering the managed columns only, leaving user-added columns alone. */
export const TABLE_SPECS_BY_TITLE: Record<string, TableSpec> = Object.fromEntries(
  DATA_TABLE_NAMES.map((name) => [TABLE_SPECS[name].title, TABLE_SPECS[name]]),
);

/**
 * A1 range covering only the columns budgIT manages. User-added columns after
 * the managed ones are never cleared or overwritten.
 */
export function managedRange(title: string, startRow: number, endRow?: number): string {
  // Settings and _Meta use two columns; _Deleted uses three. Keep any columns a
  // user adds to the right of the managed block untouched.
  let columnCount = 2;
  if (title === SHEET_TITLES.readme) columnCount = 1;
  else if (title === SHEET_TITLES.deleted) columnCount = 3;
  else if (TABLE_SPECS_BY_TITLE[title]) columnCount = TABLE_SPECS_BY_TITLE[title].columns.length;
  const last = columnLetter(columnCount);
  return `${quoteSheet(title)}!A${startRow}:${last}${endRow ?? ""}`;
}

/* -------------------------------------------------------------------------- */
/* Cell parsing / serialisation                                                */
/* -------------------------------------------------------------------------- */

function asText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return "";
  }
}

function isBlankHeader(header: unknown[] | undefined): boolean {
  return !header || header.every((cell) => asText(cell).trim() === "");
}

export function parseNumberCell(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string") {
    const cleaned = value.replace(/[,\s₹$€£]/g, "");
    if (!cleaned) return null;
    const parsed = Number(cleaned);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export function parseBooleanCell(value: unknown): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") {
    const normalised = value.trim().toLowerCase();
    return normalised === "true" || normalised === "yes" || normalised === "1";
  }
  return false;
}

/** Google Sheets stores dates as serial days since 1899-12-30 when numeric. */
export function parseDateCell(value: unknown): string {
  if (typeof value === "number" && Number.isFinite(value)) {
    const epoch = Date.UTC(1899, 11, 30) + Math.floor(value) * 86_400_000;
    return new Date(epoch).toISOString().slice(0, 10);
  }
  const text = asText(value).trim();
  if (/^\d{4}-\d{2}-\d{2}T/.test(text)) return text.slice(0, 10);
  return text;
}

export function parseTagsCell(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map((item) => asText(item).trim()).filter(Boolean);
  }
  const text = asText(value).trim();
  if (!text) return [];
  if (text.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(text);
      if (Array.isArray(parsed)) {
        return parsed.map((item) => asText(item).trim()).filter(Boolean);
      }
    } catch {
      // Fall through to comma splitting.
    }
  }
  return text
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function parseCell(type: ColumnType, value: unknown): unknown {
  switch (type) {
    case "string":
      return asText(value).trim();
    case "nullable-string": {
      const text = asText(value).trim();
      return text ? text : null;
    }
    case "date":
      return parseDateCell(value);
    case "nullable-date": {
      const text = parseDateCell(value);
      return text ? text : null;
    }
    case "number":
      return parseNumberCell(value) ?? 0;
    case "nullable-number":
      return parseNumberCell(value);
    case "boolean":
      return parseBooleanCell(value);
    case "json":
      return parseTagsCell(value);
  }
}

function serialiseCell(type: ColumnType, value: unknown): string | number | boolean {
  if (value === null || value === undefined) return "";
  switch (type) {
    case "boolean":
      return value ? "TRUE" : "FALSE";
    case "number":
    case "nullable-number":
      return typeof value === "number" ? value : (parseNumberCell(value) ?? "");
    case "json":
      return JSON.stringify(value);
    case "string":
    case "nullable-string":
    case "date":
    case "nullable-date":
      return asText(value);
  }
}

/* -------------------------------------------------------------------------- */
/* Header validation                                                           */
/* -------------------------------------------------------------------------- */

function normaliseHeader(value: unknown): string {
  return asText(value).trim().toLowerCase().replace(/\s+/g, " ");
}

/**
 * The first N headers must match exactly (case/whitespace insensitive).
 * Extra columns after N are allowed and left untouched.
 */
export function headerMatches(expected: readonly string[], actual: unknown[]): boolean {
  if (actual.length < expected.length) return false;
  return expected.every((header, index) => normaliseHeader(actual[index]) === normaliseHeader(header));
}

export function assertHeader(table: DataTableName, actual: unknown[]): void {
  const expected = TABLE_SPECS[table].columns.map((column) => column.header);
  if (!headerMatches(expected, actual)) {
    throw new SheetsSchemaError(
      `The "${TABLE_SPECS[table].title}" sheet has an unexpected header row. Restore the original headers or create a new budgIT spreadsheet.`,
    );
  }
}

export function assertFixedHeader(title: string, expected: readonly string[], actual: unknown[]): void {
  if (!headerMatches(expected, actual)) {
    throw new SheetsSchemaError(
      `The "${title}" sheet has an unexpected header row. Restore the original headers or create a new budgIT spreadsheet.`,
    );
  }
}

/* -------------------------------------------------------------------------- */
/* Record serialisation                                                        */
/* -------------------------------------------------------------------------- */

export function serialiseRecord<K extends DataTableName>(
  table: K,
  record: TableRecordMap[K],
): (string | number | boolean)[] {
  const raw = record as unknown as Record<string, unknown>;
  return TABLE_SPECS[table].columns.map((column) => serialiseCell(column.type, raw[column.key]));
}

export function serialiseRows<K extends DataTableName>(
  table: K,
  records: TableRecordMap[K][],
): (string | number | boolean)[][] {
  return records.map((record) => serialiseRecord(table, record));
}

export function recordsEqual<K extends DataTableName>(
  table: K,
  a: TableRecordMap[K],
  b: TableRecordMap[K],
): boolean {
  return JSON.stringify(serialiseRecord(table, a)) === JSON.stringify(serialiseRecord(table, b));
}

/**
 * Non-generic variants used by the merge engine, which iterates over every
 * table at runtime. The typed versions above stay the default elsewhere.
 */
export function serialiseRecordAny(table: TableName, record: unknown): (string | number | boolean)[] {
  if (table === "settings") return [];
  const raw = record as Record<string, unknown>;
  return TABLE_SPECS[table].columns.map((column) => serialiseCell(column.type, raw[column.key]));
}

export function serialiseRowsAny(table: TableName, records: unknown[]): (string | number | boolean)[][] {
  if (table === "settings") return [];
  return records.map((record) => serialiseRecordAny(table, record));
}

export function recordsEqualAny(table: TableName, a: unknown, b: unknown): boolean {
  if (table === "settings") return false;
  return JSON.stringify(serialiseRecordAny(table, a)) === JSON.stringify(serialiseRecordAny(table, b));
}

export function recordLabel(table: TableName, record: { id: string }): string {
  const raw = record as unknown as Record<string, unknown>;
  switch (table) {
    case "transactions":
    case "recurring":
      return String(raw.description ?? record.id);
    case "categories":
    case "paymentMethods":
    case "goals":
      return String(raw.name ?? record.id);
    case "budgets":
      return String(raw.month ?? record.id);
    case "categoryBudgets":
      return `${String(raw.month ?? "")} · ${String(raw.categoryId ?? record.id)}`;
    case "goalContributions":
      return `${String(raw.date ?? "")} · ${String(raw.goalId ?? record.id)}`;
    case "settings":
      return "Settings";
  }
}

/* -------------------------------------------------------------------------- */
/* Row parsing                                                                 */
/* -------------------------------------------------------------------------- */

interface ParseResult<K extends DataTableName> {
  records: TableRecordMap[K][];
  warnings: string[];
  /** Spreadsheet row number (1-based) for each valid record ID. */
  rowNumbers: Record<string, number>;
}

function pushWarning(warnings: string[], message: string): void {
  if (warnings.length < 60) warnings.push(message);
  else if (warnings.length === 60) warnings.push("…more unreadable rows were skipped.");
}

function validateRecord(table: DataTableName, record: Record<string, unknown>): string[] {
  const errors: string[] = [];
  if (!String(record.id ?? "").trim()) errors.push("missing ID");
  if (!String(record.updatedAt ?? "").trim()) errors.push("missing Updated At");

  switch (table) {
    case "transactions":
      if (!isValidISODate(record.date)) errors.push("invalid date");
      if (!Number.isFinite(record.amount) || (record.amount as number) <= 0) errors.push("invalid amount");
      if (!TRANSACTION_TYPES.includes(record.type as (typeof TRANSACTION_TYPES)[number])) errors.push("invalid type");
      if (!String(record.categoryId ?? "").trim()) errors.push("missing category ID");
      if (!String(record.paymentMethodId ?? "").trim()) errors.push("missing payment method ID");
      break;
    case "categories":
      if (!String(record.name ?? "").trim()) errors.push("missing name");
      if (!CATEGORY_TYPES.includes(record.type as (typeof CATEGORY_TYPES)[number])) errors.push("invalid category type");
      break;
    case "paymentMethods":
      if (!String(record.name ?? "").trim()) errors.push("missing name");
      break;
    case "budgets":
      if (!isValidMonthKey(record.month)) errors.push("invalid month");
      break;
    case "categoryBudgets":
      if (!isValidMonthKey(record.month)) errors.push("invalid month");
      if (!String(record.categoryId ?? "").trim()) errors.push("missing category ID");
      if (!Number.isFinite(record.amount)) errors.push("invalid amount");
      break;
    case "goals":
      if (!String(record.name ?? "").trim()) errors.push("missing name");
      if (!Number.isFinite(record.targetAmount) || (record.targetAmount as number) < 0) errors.push("invalid target amount");
      if (!GOAL_STATUSES.includes(record.status as (typeof GOAL_STATUSES)[number])) errors.push("invalid status");
      break;
    case "goalContributions":
      if (!String(record.goalId ?? "").trim()) errors.push("missing goal ID");
      if (!isValidISODate(record.date)) errors.push("invalid date");
      if (!Number.isFinite(record.amount)) errors.push("invalid amount");
      break;
    case "recurring":
      if (!String(record.description ?? "").trim()) errors.push("missing description");
      if (!Number.isFinite(record.amount) || (record.amount as number) <= 0) errors.push("invalid amount");
      if (!TRANSACTION_TYPES.includes(record.type as (typeof TRANSACTION_TYPES)[number])) errors.push("invalid type");
      if (!String(record.categoryId ?? "").trim()) errors.push("missing category ID");
      if (!String(record.paymentMethodId ?? "").trim()) errors.push("missing payment method ID");
      if (!["weekly", "monthly", "yearly"].includes(String(record.frequency))) errors.push("invalid frequency");
      if (!isValidISODate(record.startDate)) errors.push("invalid start date");
      break;
  }

  return errors;
}

export function parseTableRows<K extends DataTableName>(
  table: K,
  values: (string | number | boolean)[][] | undefined,
): ParseResult<K> {
  const warnings: string[] = [];
  const rowNumbers: Record<string, number> = {};
  if (!values || values.length === 0) return { records: [], warnings, rowNumbers };

  const header = values[0] ?? [];
  if (isBlankHeader(header)) return { records: [], warnings, rowNumbers };
  assertHeader(table, header);

  const records: TableRecordMap[K][] = [];
  const seen = new Set<string>();
  const now = nowISO();

  for (let index = 1; index < values.length; index += 1) {
    const row = values[index] ?? [];
    if (row.every((cell) => asText(cell).trim() === "")) continue;

    const raw: Record<string, unknown> = {};
    TABLE_SPECS[table].columns.forEach((column, columnIndex) => {
      raw[column.key] = parseCell(column.type, row[columnIndex]);
    });

    if (!raw.createdAt) raw.createdAt = now;
    if (!raw.updatedAt) raw.updatedAt = String(raw.createdAt);
    raw.schemaVersion = SCHEMA_VERSION;
    if (table === "transactions" && !raw.tags) raw.tags = [];

    const errors = validateRecord(table, raw);
    if (errors.length > 0) {
      pushWarning(warnings, `${TABLE_SPECS[table].title} row ${index + 1}: ${errors.join(", ")}.`);
      continue;
    }

    const id = String(raw.id);
    if (seen.has(id)) {
      pushWarning(warnings, `${TABLE_SPECS[table].title} row ${index + 1}: duplicate ID \"${id}\" was skipped.`);
      continue;
    }
    seen.add(id);
    rowNumbers[id] = index + 1;
    records.push(raw as unknown as TableRecordMap[K]);
  }

  return { records, warnings, rowNumbers };
}

/* -------------------------------------------------------------------------- */
/* Settings key/value sheet                                                    */
/* -------------------------------------------------------------------------- */

export function serialiseSettingsRows(settings: AppSettings): (string | number | boolean)[][] {
  const rows: (string | number | boolean)[][] = [[SETTINGS_UPDATED_AT_KEY, settings.updatedAt]];
  for (const key of SYNCED_SETTING_KEYS) {
    rows.push([key, JSON.stringify(settings[key] ?? null)]);
  }
  return rows;
}

export interface ParsedSettings {
  values: Partial<AppSettings>;
  updatedAt: string | null;
  warnings: string[];
}

export function parseSettingsRows(
  values: (string | number | boolean)[][] | undefined,
): ParsedSettings {
  const warnings: string[] = [];
  const result: Partial<AppSettings> = {};
  let updatedAt: string | null = null;
  if (!values || values.length === 0) return { values: result, updatedAt, warnings };

  const header = values[0] ?? [];
  if (isBlankHeader(header)) return { values: result, updatedAt, warnings };
  assertFixedHeader(SHEET_TITLES.settings, SETTINGS_HEADERS, header);

  for (let index = 1; index < values.length; index += 1) {
    const row = values[index] ?? [];
    const key = asText(row[0]).trim();
    if (!key) continue;
    const rawValue = row[1];
    if (key === SETTINGS_UPDATED_AT_KEY) {
      updatedAt = asText(rawValue).trim() || null;
      continue;
    }
    if (!(SYNCED_SETTING_KEYS as readonly string[]).includes(key)) continue;

    try {
      const parsed: unknown = JSON.parse(asText(rawValue));
      (result as Record<string, unknown>)[key] = parsed;
    } catch {
      // A hand-edited cell may contain a plain string. Accept it for text
      // settings rather than discarding the whole row.
      if (key === "currency" || key === "locale" || key === "theme") {
        (result as Record<string, unknown>)[key] = asText(rawValue).trim();
      } else {
        warnings.push(`Settings row ${index + 1}: could not read "${key}" and skipped it.`);
      }
    }
  }

  return { values: result, updatedAt, warnings };
}

export function settingsContentEqual(a: AppSettings, b: AppSettings): boolean {
  return JSON.stringify(serialiseSettingsRows(a).slice(1)) === JSON.stringify(serialiseSettingsRows(b).slice(1));
}

/* -------------------------------------------------------------------------- */
/* _Meta and _Deleted                                                          */
/* -------------------------------------------------------------------------- */

export const META_KEYS = ["app", "schemaVersion", "createdAt", "revision", "lastSyncedAt"] as const;

export interface SheetMeta {
  app: string;
  schemaVersion: number;
  createdAt: string;
  revision: number;
  lastSyncedAt: string | null;
}

export function serialiseMetaRows(meta: SheetMeta): (string | number | boolean)[][] {
  return [
    ["app", meta.app],
    ["schemaVersion", meta.schemaVersion],
    ["createdAt", meta.createdAt],
    ["revision", meta.revision],
    ["lastSyncedAt", meta.lastSyncedAt ?? ""],
  ];
}

export function parseMetaValues(
  values: (string | number | boolean)[][] | undefined,
): { meta: SheetMeta | null; warnings: string[] } {
  const warnings: string[] = [];
  if (!values || values.length === 0) return { meta: null, warnings };

  const header = values[0] ?? [];
  if (isBlankHeader(header)) return { meta: null, warnings };
  assertFixedHeader(SHEET_TITLES.meta, META_HEADERS, header);

  const map = new Map<string, string>();
  for (let index = 1; index < values.length; index += 1) {
    const row = values[index] ?? [];
    const key = asText(row[0]).trim();
    if (key) map.set(key, asText(row[1]).trim());
  }

  const app = map.get("app") ?? "";
  if (!app) return { meta: null, warnings };

  const schemaVersion = Number(map.get("schemaVersion") ?? 0);
  const revision = Number(map.get("revision") ?? 0);
  return {
    meta: {
      app,
      schemaVersion: Number.isFinite(schemaVersion) ? schemaVersion : 0,
      createdAt: map.get("createdAt") || nowISO(),
      revision: Number.isFinite(revision) ? revision : 0,
      lastSyncedAt: map.get("lastSyncedAt") || null,
    },
    warnings,
  };
}

export function serialiseTombstoneRows(tombstones: RemoteTombstone[]): (string | number | boolean)[][] {
  return tombstones.map((tombstone) => [tombstone.table, tombstone.id, tombstone.deletedAt]);
}

export function parseTombstoneRows(
  values: (string | number | boolean)[][] | undefined,
): { tombstones: RemoteTombstone[]; warnings: string[] } {
  const warnings: string[] = [];
  if (!values || values.length === 0) return { tombstones: [], warnings };

  const header = values[0] ?? [];
  if (isBlankHeader(header)) return { tombstones: [], warnings };
  assertFixedHeader(SHEET_TITLES.deleted, DELETED_HEADERS, header);

  const tombstones: RemoteTombstone[] = [];
  for (let index = 1; index < values.length; index += 1) {
    const row = values[index] ?? [];
    const table = asText(row[0]).trim() as TableName;
    const id = asText(row[1]).trim();
    const deletedAt = asText(row[2]).trim();
    if (!id) continue;
    if (!(TABLES as readonly string[]).includes(table)) {
      warnings.push(`_Deleted row ${index + 1}: unknown table "${table}" was ignored.`);
      continue;
    }
    if (!deletedAt) {
      warnings.push(`_Deleted row ${index + 1}: missing deletion timestamp was ignored.`);
      continue;
    }
    tombstones.push({ table, id, deletedAt });
  }

  return { tombstones, warnings };
}
