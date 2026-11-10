import { describe, expect, it } from "vitest";
import { SCHEMA_VERSION, type Transaction } from "@/domain/types";
import { defaultSettings } from "@/data/defaults";
import {
  META_HEADERS,
  TABLE_SPECS,
  assertFixedHeader,
  assertHeader,
  headerMatches,
  managedRange,
  parseDateCell,
  parseMetaValues,
  parseSettingsRows,
  parseTableRows,
  parseTombstoneRows,
  serialiseMetaRows,
  serialiseRecord,
  serialiseSettingsRows,
  serialiseTombstoneRows,
} from "./schema";
import { SHEET_TITLES } from "./config";
import { SheetsSchemaError } from "./errors";

const NOW = "2026-01-01T00:00:00.000Z";

function makeTransaction(overrides: Partial<Transaction> = {}): Transaction {
  return {
    id: "tx_1",
    date: "2026-01-05",
    description: "Coffee",
    amount: 120.5,
    type: "expense",
    categoryId: "cat_food",
    subcategoryId: null,
    paymentMethodId: "pm_cash",
    tags: ["treat", "morning"],
    notes: "=SUM(A1:A2)",
    recurringId: null,
    source: "manual",
    dedupeHash: null,
    createdAt: NOW,
    updatedAt: NOW,
    schemaVersion: SCHEMA_VERSION,
    ...overrides,
  };
}

function headers(table: keyof typeof TABLE_SPECS): string[] {
  return TABLE_SPECS[table].columns.map((column) => column.header);
}

describe("header validation", () => {
  it("matches headers case- and whitespace-insensitively", () => {
    expect(headerMatches(["ID", "Description"], [" id ", "DESCRIPTION"])).toBe(true);
    expect(headerMatches(["ID", "Description"], ["ID", "Notes"])).toBe(false);
    expect(headerMatches(["ID", "Description"], ["ID"])).toBe(false);
  });

  it("allows extra user columns after the managed headers", () => {
    expect(headerMatches(["ID", "Name"], ["ID", "Name", "My column"])).toBe(true);
  });

  it("throws a schema error when the managed columns are reordered", () => {
    const actual = headers("transactions");
    [actual[1], actual[2]] = [actual[2], actual[1]];
    expect(() => assertHeader("transactions", actual)).toThrow(SheetsSchemaError);
  });

  it("validates fixed headers for settings and metadata", () => {
    expect(() => assertFixedHeader(SHEET_TITLES.settings, ["Key", "Value"], ["key", " value "])).not.toThrow();
    expect(() => assertFixedHeader(SHEET_TITLES.settings, ["Key", "Value"], ["Value", "Key"])).toThrow(
      SheetsSchemaError,
    );
  });
});

describe("uninitialised sheets", () => {
  it("treats a blank header row as empty rather than a schema error", () => {
    expect(parseTableRows("transactions", [["", "", ""]])).toEqual({
      records: [],
      warnings: [],
      rowNumbers: {},
    });
    expect(parseSettingsRows([["", ""]])).toMatchObject({ values: {}, updatedAt: null });
    expect(parseMetaValues([["", ""]])).toEqual({ meta: null, warnings: [] });
    expect(parseTombstoneRows([["", "", ""]])).toEqual({ tombstones: [], warnings: [] });
  });
});

describe("record serialisation", () => {
  it("round-trips a transaction without losing typed fields", () => {
    const transaction = makeTransaction();
    const values = [headers("transactions"), serialiseRecord("transactions", transaction)];

    const parsed = parseTableRows("transactions", values);

    expect(parsed.warnings).toEqual([]);
    expect(parsed.rowNumbers[transaction.id]).toBe(2);
    expect(parsed.records).toHaveLength(1);
    expect(parsed.records[0]).toMatchObject({
      id: transaction.id,
      date: transaction.date,
      description: transaction.description,
      amount: transaction.amount,
      type: "expense",
      categoryId: transaction.categoryId,
      subcategoryId: null,
      paymentMethodId: transaction.paymentMethodId,
      tags: ["treat", "morning"],
      notes: "=SUM(A1:A2)",
      createdAt: NOW,
      updatedAt: NOW,
    });
  });

  it("writes user text as text rather than a formula", () => {
    const row = serialiseRecord("transactions", makeTransaction({ description: "=IMPORTXML(A1)" }));
    expect(row[2]).toBe("=IMPORTXML(A1)");
    expect(typeof row[2]).toBe("string");
  });

  it("skips duplicate IDs and invalid amounts with clear warnings", () => {
    const transaction = makeTransaction();
    const validRow = serialiseRecord("transactions", transaction);
    const badAmount = serialiseRecord("transactions", makeTransaction({ id: "tx_bad", amount: 0 }));

    const parsed = parseTableRows("transactions", [
      headers("transactions"),
      validRow,
      validRow,
      badAmount,
    ]);

    expect(parsed.records.map((record) => record.id)).toEqual([transaction.id]);
    expect(parsed.warnings.join(" ")).toMatch(/duplicate ID/);
    expect(parsed.warnings.join(" ")).toMatch(/invalid amount/);
  });

  it("parses Google Sheets numeric date serials", () => {
    expect(parseDateCell(45000)).toBe("2023-03-15");
    expect(parseDateCell("2026-01-05")).toBe("2026-01-05");
    expect(parseDateCell("2026-01-05T10:00:00.000Z")).toBe("2026-01-05");
  });
});

describe("A1 ranges", () => {
  it("covers only the managed columns so user-added columns stay untouched", () => {
    expect(managedRange(SHEET_TITLES.transactions, 2)).toBe(`'${SHEET_TITLES.transactions}'!A2:P`);
    expect(managedRange(SHEET_TITLES.settings, 2, 2)).toBe(`'${SHEET_TITLES.settings}'!A2:B2`);
    expect(managedRange(SHEET_TITLES.deleted, 2, 2)).toBe(`'${SHEET_TITLES.deleted}'!A2:C2`);
  });
});

describe("settings sheet", () => {
  it("never serialises device-local settings", () => {
    const rows = serialiseSettingsRows(defaultSettings());
    const keys = rows.map((row) => row[0]);
    expect(keys).toContain("currency");
    expect(keys).not.toContain("storageMode");
    expect(keys).not.toContain("lastSyncedAt");
  });

  it("ignores device-local keys when reading", () => {
    const parsed = parseSettingsRows([
      ["Key", "Value"],
      ["currency", JSON.stringify("INR")],
      ["storageMode", JSON.stringify("local")],
      ["lastSyncedAt", JSON.stringify(null)],
      ["__updatedAt", NOW],
    ]);

    expect(parsed.values.currency).toBe("INR");
    expect(parsed.values).not.toHaveProperty("storageMode");
    expect(parsed.values).not.toHaveProperty("lastSyncedAt");
    expect(parsed.updatedAt).toBe(NOW);
  });

  it("accepts a plain string for text settings from a hand-edited cell", () => {
    const parsed = parseSettingsRows([
      ["Key", "Value"],
      ["currency", "USD"],
    ]);
    expect(parsed.values.currency).toBe("USD");
  });
});

describe("metadata and tombstones", () => {
  it("round-trips metadata", () => {
    const meta = {
      app: "budgIT",
      schemaVersion: 1,
      createdAt: NOW,
      revision: 7,
      lastSyncedAt: NOW,
    };
    const parsed = parseMetaValues([[...META_HEADERS], ...serialiseMetaRows(meta)]);
    expect(parsed.meta).toEqual(meta);
  });

  it("round-trips tombstones and ignores unknown tables", () => {
    const rows = [
      ["Table", "ID", "Deleted At"],
      ...serialiseTombstoneRows([
        { table: "transactions", id: "tx_1", deletedAt: NOW },
      ]),
      ["not_a_table", "x", NOW],
    ];
    const parsed = parseTombstoneRows(rows);
    expect(parsed.tombstones).toEqual([{ table: "transactions", id: "tx_1", deletedAt: NOW }]);
    expect(parsed.warnings.join(" ")).toMatch(/unknown table/);
  });
});
