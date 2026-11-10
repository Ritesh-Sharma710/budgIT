import { beforeEach, describe, expect, it } from "vitest";
import { EMPTY_DATA, type BackupData } from "@/data/backup";
import { defaultSettings } from "@/data/defaults";
import type { Transaction } from "@/domain/types";
import { SCHEMA_VERSION } from "@/domain/types";
import { SHEET_TITLES } from "./config";
import { ConcurrentSyncError, SheetsSchemaError } from "./errors";
import { readRemoteSnapshot, syncNow, writeRemotePlan, clearRemoteData } from "./sync";
import { previewSync } from "./sync";
import { TABLE_SPECS } from "./schema";
import type {
  DriveSpreadsheet,
  GoogleAccount,
  SheetsTransport,
  SpreadsheetInfo,
  SpreadsheetRef,
  SyncLocalStore,
  ValueRange,
} from "./types";

const NOW = "2026-01-01T00:00:00.000Z";

type Cell = string | number | boolean;

interface FakeSheet {
  sheetId: number;
  title: string;
  values: Cell[][];
}

interface FakeSpreadsheet {
  id: string;
  name: string;
  sheets: Map<string, FakeSheet>;
}

interface ParsedRange {
  title: string;
  startRow: number;
  endRow?: number;
  startCol: number;
  endCol?: number;
}

function columnIndex(letters: string): number {
  let value = 0;
  for (const letter of letters) value = value * 26 + (letter.charCodeAt(0) - 64);
  return value - 1;
}

function cellRef(text: string): { row?: number; col: number } {
  const match = /^([A-Z]+)(\d+)?$/.exec(text.trim().toUpperCase());
  if (!match) throw new Error(`Unsupported A1 cell: ${text}`);
  return { col: columnIndex(match[1]), row: match[2] ? Number(match[2]) : undefined };
}

function parseA1(range: string): ParsedRange {
  const bang = range.lastIndexOf("!");
  if (bang < 0) throw new Error(`Unsupported A1 range: ${range}`);
  const rawTitle = range.slice(0, bang);
  const title = rawTitle.startsWith("'") ? rawTitle.slice(1, -1).replace(/''/g, "'") : rawTitle;
  const cells = range.slice(bang + 1);
  const [startText, endText] = cells.split(":");
  const start = cellRef(startText);
  const end = endText ? cellRef(endText) : undefined;
  if (!start.row) throw new Error(`Range needs a start row: ${range}`);
  return {
    title,
    startRow: start.row,
    startCol: start.col,
    endRow: endText ? end?.row : start.row,
    endCol: endText ? end?.col : start.col,
  };
}

function rowIsEmpty(row: Cell[] | undefined): boolean {
  return !row || row.every((cell) => String(cell ?? "").trim() === "");
}

class FakeTransport implements SheetsTransport {
  private counter = 1;
  private readonly spreadsheets = new Map<string, FakeSpreadsheet>();

  async getUserInfo(): Promise<GoogleAccount> {
    return { email: "test@example.com", name: "Test User" };
  }

  async listSpreadsheets(): Promise<DriveSpreadsheet[]> {
    return [...this.spreadsheets.values()].map((spreadsheet) => ({
      id: spreadsheet.id,
      name: spreadsheet.name,
    }));
  }

  async createSpreadsheet(title: string, sheetTitles: readonly string[]): Promise<SpreadsheetRef> {
    const id = `sheet_${this.counter++}`;
    const spreadsheet: FakeSpreadsheet = { id, name: title, sheets: new Map() };
    this.spreadsheets.set(id, spreadsheet);
    for (const sheetTitle of sheetTitles) this.addSheet(spreadsheet, sheetTitle);
    return { id, name: title, url: `https://docs.google.com/spreadsheets/d/${id}/edit` };
  }

  async getSpreadsheet(id: string): Promise<SpreadsheetInfo> {
    const spreadsheet = this.require(id);
    return {
      id,
      name: spreadsheet.name,
      url: `https://docs.google.com/spreadsheets/d/${id}/edit`,
      sheets: [...spreadsheet.sheets.values()].map((sheet) => ({
        title: sheet.title,
        sheetId: sheet.sheetId,
        columnCount: 26,
        rowCount: Math.max(sheet.values.length, 1000),
      })),
    };
  }

  async batchGetValues(id: string, ranges: string[]): Promise<ValueRange[]> {
    const spreadsheet = this.require(id);
    return ranges.map((range) => {
      const parsed = parseA1(range);
      const sheet = spreadsheet.sheets.get(parsed.title);
      if (!sheet || sheet.values.length === 0) return { range };

      const endRow = Math.min(parsed.endRow ?? sheet.values.length, sheet.values.length);
      const endCol = parsed.endCol ?? Math.max(0, ...sheet.values.map((row) => row.length - 1));
      const rows: Cell[][] = [];
      for (let row = parsed.startRow; row <= endRow; row += 1) {
        const source = sheet.values[row - 1] ?? [];
        rows.push(source.slice(parsed.startCol, endCol + 1));
      }
      while (rows.length > 0 && rowIsEmpty(rows[rows.length - 1])) rows.pop();
      return rows.length > 0 ? { range, values: rows } : { range };
    });
  }

  async batchUpdateValues(id: string, data: ValueRange[]): Promise<void> {
    const spreadsheet = this.require(id);
    for (const valueRange of data) {
      const parsed = parseA1(valueRange.range);
      const sheet = this.requireSheet(spreadsheet, parsed.title);
      const rows = valueRange.values ?? [];
      rows.forEach((row, rowOffset) => {
        const targetRow = parsed.startRow + rowOffset - 1;
        while (sheet.values.length <= targetRow) sheet.values.push([]);
        const cells = sheet.values[targetRow];
        row.forEach((cell, colOffset) => {
          const targetCol = parsed.startCol + colOffset;
          while (cells.length <= targetCol) cells.push("");
          cells[targetCol] = cell;
        });
      });
    }
  }

  async batchClearValues(id: string, ranges: string[]): Promise<void> {
    const spreadsheet = this.require(id);
    for (const range of ranges) {
      const parsed = parseA1(range);
      const sheet = spreadsheet.sheets.get(parsed.title);
      if (!sheet) continue;
      const endRow = Math.min(parsed.endRow ?? sheet.values.length, sheet.values.length);
      const endCol = parsed.endCol ?? Math.max(0, ...sheet.values.map((row) => row.length - 1));
      for (let row = parsed.startRow; row <= endRow; row += 1) {
        const cells = sheet.values[row - 1];
        if (!cells) continue;
        for (let col = parsed.startCol; col <= endCol; col += 1) cells[col] = "";
      }
      while (sheet.values.length > 0 && rowIsEmpty(sheet.values[sheet.values.length - 1])) {
        sheet.values.pop();
      }
    }
  }

  async batchUpdateSpreadsheet(id: string, requests: unknown[]): Promise<void> {
    const spreadsheet = this.require(id);
    for (const request of requests as { addSheet?: { properties?: { title?: string } } }[]) {
      const title = request.addSheet?.properties?.title;
      if (title) this.addSheet(spreadsheet, title);
    }
  }

  getSheetValues(id: string, title: string): Cell[][] | undefined {
    const sheet = this.require(id).sheets.get(title);
    return sheet ? structuredClone(sheet.values) : undefined;
  }

  setSheetValues(id: string, title: string, values: Cell[][]): void {
    const spreadsheet = this.require(id);
    const sheet = this.requireSheet(spreadsheet, title);
    sheet.values = structuredClone(values);
  }

  setMetaRevision(id: string, revision: number): void {
    const sheet = this.requireSheet(this.require(id), SHEET_TITLES.meta);
    const row = sheet.values.findIndex((cells) => String(cells[0] ?? "") === "revision");
    if (row < 0) throw new Error("No revision row");
    sheet.values[row][1] = revision;
  }

  private require(id: string): FakeSpreadsheet {
    const spreadsheet = this.spreadsheets.get(id);
    if (!spreadsheet) throw new Error(`Missing spreadsheet ${id}`);
    return spreadsheet;
  }

  private requireSheet(spreadsheet: FakeSpreadsheet, title: string): FakeSheet {
    const sheet = spreadsheet.sheets.get(title);
    if (!sheet) throw new Error(`Missing sheet ${title}`);
    return sheet;
  }

  private addSheet(spreadsheet: FakeSpreadsheet, title: string): void {
    if (spreadsheet.sheets.has(title)) return;
    spreadsheet.sheets.set(title, {
      sheetId: spreadsheet.sheets.size,
      title,
      values: [],
    });
  }
}

class MemoryStore implements SyncLocalStore {
  data: BackupData;
  lastSyncedAt: string | null;

  constructor(data: BackupData, lastSyncedAt: string | null = null) {
    this.data = structuredClone(data);
    this.lastSyncedAt = lastSyncedAt;
  }

  async readAll(): Promise<BackupData> {
    return structuredClone(this.data);
  }

  async applyPlan(plan: { data: BackupData }): Promise<void> {
    this.data = structuredClone(plan.data);
  }

  async replaceAll(data: BackupData): Promise<void> {
    this.data = structuredClone(data);
  }

  async setLastSyncedAt(at: string): Promise<void> {
    this.lastSyncedAt = at;
  }
}

function makeTransaction(id = "tx_1", overrides: Partial<Transaction> = {}): Transaction {
  return {
    id,
    date: "2026-01-05",
    description: `Transaction ${id}`,
    amount: 120,
    type: "expense",
    categoryId: "cat_food",
    subcategoryId: null,
    paymentMethodId: "pm_cash",
    tags: ["test"],
    notes: null,
    recurringId: null,
    source: "manual",
    dedupeHash: null,
    createdAt: NOW,
    updatedAt: NOW,
    schemaVersion: SCHEMA_VERSION,
    ...overrides,
  };
}

function makeStore(overrides: Partial<BackupData> = {}, lastSyncedAt: string | null = null): MemoryStore {
  return new MemoryStore(
    {
      ...EMPTY_DATA,
      settings: [defaultSettings()],
      ...overrides,
    },
    lastSyncedAt,
  );
}

function metaValue(transport: FakeTransport, id: string, key: string): Cell | undefined {
  const rows = transport.getSheetValues(id, SHEET_TITLES.meta) ?? [];
  return rows.find((row) => String(row[0] ?? "") === key)?.[1];
}

let transport: FakeTransport;
let spreadsheetId: string;

beforeEach(async () => {
  transport = new FakeTransport();
  const ref = await transport.createSpreadsheet("budgIT test", []);
  spreadsheetId = ref.id;
});

describe("syncNow", () => {
  it("creates the worksheet structure and pushes local records", async () => {
    const transaction = makeTransaction();
    const store = makeStore({ transactions: [transaction] });

    const result = await syncNow(transport, spreadsheetId, store, {
      strategy: "merge",
      lastSyncedAt: null,
      firstConnect: true,
    });

    expect(result.pushed).toBe(1);
    expect(result.pulled).toBe(0);
    expect(store.lastSyncedAt).toBe(result.lastSyncedAt);

    const rows = transport.getSheetValues(spreadsheetId, SHEET_TITLES.transactions);
    expect(rows?.[0]).toEqual(TABLE_SPECS.transactions.columns.map((column) => column.header));
    expect(rows?.[1]?.[0]).toBe(transaction.id);

    expect(metaValue(transport, spreadsheetId, "app")).toBe("budgIT");
    expect(metaValue(transport, spreadsheetId, "schemaVersion")).toBe(1);
    expect(metaValue(transport, spreadsheetId, "revision")).toBe(1);
    expect(metaValue(transport, spreadsheetId, "lastSyncedAt")).toBe(result.lastSyncedAt);
  });

  it("pulls spreadsheet records into a fresh device", async () => {
    const transaction = makeTransaction();
    await syncNow(transport, spreadsheetId, makeStore({ transactions: [transaction] }), {
      strategy: "merge",
      lastSyncedAt: null,
      firstConnect: true,
    });

    const secondDevice = makeStore();
    const result = await syncNow(transport, spreadsheetId, secondDevice, {
      strategy: "merge",
      lastSyncedAt: null,
      firstConnect: true,
    });

    expect(result.pulled).toBe(1);
    expect(secondDevice.data.transactions.map((record) => record.id)).toEqual([transaction.id]);
  });

  it("propagates deletions through _Deleted tombstones", async () => {
    const transaction = makeTransaction();
    const firstDevice = makeStore({ transactions: [transaction] });
    const firstSync = await syncNow(transport, spreadsheetId, firstDevice, {
      strategy: "merge",
      lastSyncedAt: null,
      firstConnect: true,
    });

    const secondDevice = makeStore();
    const secondSync = await syncNow(transport, spreadsheetId, secondDevice, {
      strategy: "merge",
      lastSyncedAt: null,
      firstConnect: true,
    });
    expect(secondDevice.data.transactions).toHaveLength(1);

    firstDevice.data.transactions = [];
    const deletion = await syncNow(transport, spreadsheetId, firstDevice, {
      strategy: "merge",
      lastSyncedAt: firstSync.lastSyncedAt,
      firstConnect: false,
    });

    expect(deletion.remoteDeletions).toBe(1);
    expect(transport.getSheetValues(spreadsheetId, SHEET_TITLES.transactions) ?? []).toHaveLength(1);
    const deletedRows = transport.getSheetValues(spreadsheetId, SHEET_TITLES.deleted) ?? [];
    expect(
      deletedRows.some(
        (row) => String(row[0] ?? "") === "transactions" && String(row[1] ?? "") === transaction.id,
      ),
    ).toBe(true);

    const followUp = await syncNow(transport, spreadsheetId, secondDevice, {
      strategy: "merge",
      lastSyncedAt: secondSync.lastSyncedAt,
      firstConnect: false,
    });

    expect(followUp.localDeletions).toBe(1);
    expect(secondDevice.data.transactions).toEqual([]);
  });

  it("rejects a spreadsheet whose managed headers were changed", async () => {
    const ref = await transport.createSpreadsheet("Wrong headers", [SHEET_TITLES.transactions]);
    transport.setSheetValues(ref.id, SHEET_TITLES.transactions, [["Wrong header"]]);

    await expect(
      syncNow(transport, ref.id, makeStore(), {
        strategy: "merge",
        lastSyncedAt: null,
        firstConnect: true,
      }),
    ).rejects.toBeInstanceOf(SheetsSchemaError);
  });

  it("applies pull-remote by replacing the device and leaving the sheet as the source", async () => {
    const remoteTransaction = makeTransaction("remote_tx");
    await syncNow(transport, spreadsheetId, makeStore({ transactions: [remoteTransaction] }), {
      strategy: "merge",
      lastSyncedAt: null,
      firstConnect: true,
    });

    const device = makeStore({ transactions: [makeTransaction("local_tx")] });
    const result = await syncNow(transport, spreadsheetId, device, {
      strategy: "pull-remote",
      lastSyncedAt: null,
      firstConnect: true,
    });

    expect(result.pushed).toBe(0);
    expect(device.data.transactions.map((record) => record.id)).toEqual(["remote_tx"]);
    const rows = transport.getSheetValues(spreadsheetId, SHEET_TITLES.transactions) ?? [];
    expect(rows.map((row) => row[0])).toEqual([
      TABLE_SPECS.transactions.columns[0].header,
      "remote_tx",
    ]);
  });

  it("detects a stale revision before writing", async () => {
    const store = makeStore({ transactions: [makeTransaction()] });
    const result = await syncNow(transport, spreadsheetId, store, {
      strategy: "merge",
      lastSyncedAt: null,
      firstConnect: true,
    });

    const remote = await readRemoteSnapshot(transport, spreadsheetId);
    const { plan } = await previewSync(transport, spreadsheetId, store, {
      strategy: "merge",
      lastSyncedAt: result.lastSyncedAt,
      firstConnect: false,
    });

    transport.setMetaRevision(spreadsheetId, 99);
    await expect(
      writeRemotePlan(transport, remote, plan, {
        strategy: "merge",
        syncedAt: new Date().toISOString(),
      }),
    ).rejects.toBeInstanceOf(ConcurrentSyncError);
  });

  it("clears remote data while preserving headers and bumping the revision", async () => {
    await syncNow(transport, spreadsheetId, makeStore({ transactions: [makeTransaction()] }), {
      strategy: "merge",
      lastSyncedAt: null,
      firstConnect: true,
    });

    await clearRemoteData(transport, spreadsheetId);

    expect(transport.getSheetValues(spreadsheetId, SHEET_TITLES.transactions) ?? []).toHaveLength(1);
    expect(metaValue(transport, spreadsheetId, "revision")).toBe(2);
  });
});
