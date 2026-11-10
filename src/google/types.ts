import type {
  AppSettings,
  Category,
  CategoryBudget,
  GoalContribution,
  MonthlyBudget,
  PaymentMethod,
  RecurringRule,
  SavingsGoal,
  Transaction,
} from "@/domain/types";
import type { BackupData } from "@/data/backup";
import type { TableName } from "@/data/db";
import type { SheetMeta } from "./schema";

/* -------------------------------------------------------------------------- */
/* Google API / OAuth                                                          */
/* -------------------------------------------------------------------------- */

export interface TokenInfo {
  accessToken: string;
  /** Epoch milliseconds. */
  expiresAt: number;
  scope: string;
}

export interface GoogleAccount {
  email: string;
  name: string;
}

export interface DriveSpreadsheet {
  id: string;
  name: string;
  modifiedTime?: string;
  webViewLink?: string;
}

export interface SpreadsheetRef {
  id: string;
  name: string;
  url: string;
}

export interface SpreadsheetSheet {
  title: string;
  sheetId: number;
  rowCount?: number;
  columnCount?: number;
}

export interface SpreadsheetInfo extends SpreadsheetRef {
  sheets: SpreadsheetSheet[];
}

export interface ValueRange {
  range: string;
  majorDimension?: "ROWS" | "COLUMNS";
  values?: (string | number | boolean)[][];
}

export interface SheetsTransport {
  getUserInfo(): Promise<GoogleAccount>;
  listSpreadsheets(): Promise<DriveSpreadsheet[]>;
  createSpreadsheet(title: string, sheetTitles: readonly string[]): Promise<SpreadsheetRef>;
  getSpreadsheet(id: string): Promise<SpreadsheetInfo>;
  batchGetValues(id: string, ranges: string[]): Promise<ValueRange[]>;
  batchUpdateValues(id: string, data: ValueRange[]): Promise<void>;
  batchClearValues(id: string, ranges: string[]): Promise<void>;
  batchUpdateSpreadsheet(id: string, requests: unknown[]): Promise<void>;
}

/* -------------------------------------------------------------------------- */
/* Spreadsheet snapshot                                                        */
/* -------------------------------------------------------------------------- */

export interface RemoteTombstone {
  table: TableName;
  id: string;
  deletedAt: string;
}

export interface RemoteSnapshot {
  spreadsheetId: string;
  title: string;
  initialized: boolean;
  schemaVersion: number | null;
  revision: number;
  lastSyncedAt: string | null;
  meta: SheetMeta | null;
  data: BackupData;
  tombstones: RemoteTombstone[];
  sheetTitles: string[];
  /** Number of data rows currently stored per table (excluding the header). */
  rowCounts: Partial<Record<TableName, number>>;
  /** Highest row index used per table, used for appending. */
  lastRow: Partial<Record<TableName, number>>;
  /** Actual spreadsheet row for each record ID, so updates never shift data. */
  rowNumbers: Partial<Record<TableName, Record<string, number>>>;
  /** Last row used in `_Deleted`, used to append tombstones efficiently. */
  deletedLastRow: number;
  warnings: string[];
}

/* -------------------------------------------------------------------------- */
/* Merge / sync plans                                                          */
/* -------------------------------------------------------------------------- */

export type SyncStrategy = "merge" | "push-local" | "pull-remote";

export interface TableRecordMap {
  transactions: Transaction;
  categories: Category;
  paymentMethods: PaymentMethod;
  budgets: MonthlyBudget;
  categoryBudgets: CategoryBudget;
  goals: SavingsGoal;
  goalContributions: GoalContribution;
  recurring: RecurringRule;
  settings: AppSettings;
}

export type TableWrites = { [K in TableName]?: TableRecordMap[K][] };
export type TableDeletes = { [K in TableName]?: string[] };

export type ConflictResolution = "local" | "remote";

export interface SyncConflict {
  table: TableName;
  id: string;
  /** Short human label for the record, e.g. a description or category name. */
  label: string;
  localUpdatedAt: string;
  remoteUpdatedAt: string;
  resolution: ConflictResolution;
}

export interface SyncPreview {
  local: Partial<Record<TableName, number>>;
  remote: Partial<Record<TableName, number>>;
  merged: Partial<Record<TableName, number>>;
  /** Records that only exist on this device and will be pushed. */
  localOnly: number;
  /** Records that only exist in the spreadsheet and will be pulled. */
  remoteOnly: number;
  /** Records where the spreadsheet copy wins. */
  remoteWins: number;
  /** Records where this device's copy wins. */
  localWins: number;
  /** Local records removed because they were deleted elsewhere. */
  localDeletions: number;
  /** Spreadsheet rows removed because they were deleted here. */
  remoteDeletions: number;
  conflicts: SyncConflict[];
  warnings: string[];
  remoteIsEmpty: boolean;
  spreadsheetTitle: string;
}

export interface MergePlan {
  strategy: SyncStrategy;
  data: BackupData;
  localWrites: TableWrites;
  localDeletes: TableDeletes;
  remoteWrites: TableWrites;
  remoteDeletes: TableDeletes;
  /** New tombstones that must be written to `_Deleted`. */
  tombstones: RemoteTombstone[];
  conflicts: SyncConflict[];
  warnings: string[];
  preview: SyncPreview;
}

export interface SyncOptions {
  strategy: SyncStrategy;
  lastSyncedAt: string | null;
  firstConnect: boolean;
}

export interface SyncResult {
  preview: SyncPreview;
  pulled: number;
  pushed: number;
  localDeletions: number;
  remoteDeletions: number;
  conflicts: SyncConflict[];
  warnings: string[];
  lastSyncedAt: string;
}

/* -------------------------------------------------------------------------- */
/* Local persistence boundary (Dexie in the app, in-memory in tests)           */
/* -------------------------------------------------------------------------- */

export interface SyncLocalStore {
  readAll(): Promise<BackupData>;
  applyPlan(plan: MergePlan): Promise<void>;
  replaceAll(data: BackupData): Promise<void>;
  setLastSyncedAt(at: string): Promise<void>;
}

/* -------------------------------------------------------------------------- */
/* Connection metadata (localStorage — never tokens)                           */
/* -------------------------------------------------------------------------- */

export interface ConnectionInfo {
  spreadsheetId: string;
  spreadsheetName: string;
  spreadsheetUrl: string;
  accountEmail: string;
  accountName: string;
  connectedAt: string;
}

export interface MigrationPreview {
  spreadsheet: SpreadsheetInfo;
  preview: SyncPreview;
  remoteInitialized: boolean;
}
