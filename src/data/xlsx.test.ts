import { describe, expect, it } from "vitest";
import { buildExcelExport } from "./xlsx";
import { SCHEMA_VERSION, type Category, type PaymentMethod, type Transaction } from "@/domain/types";

const NOW = "2026-01-01T00:00:00.000Z";

const categories: Category[] = [
  {
    id: "cat_food",
    name: "Food & Dining",
    type: "expense",
    parentId: null,
    icon: null,
    color: "#f97316",
    isSystem: true,
    archivedAt: null,
    order: 0,
    createdAt: NOW,
    updatedAt: NOW,
    schemaVersion: SCHEMA_VERSION,
  },
  {
    id: "cat_salary",
    name: "Salary",
    type: "income",
    parentId: null,
    icon: null,
    color: "#10b981",
    isSystem: true,
    archivedAt: null,
    order: 1,
    createdAt: NOW,
    updatedAt: NOW,
    schemaVersion: SCHEMA_VERSION,
  },
];

const paymentMethods: PaymentMethod[] = [
  {
    id: "pm_cash",
    name: "Cash",
    isSystem: true,
    archivedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    schemaVersion: SCHEMA_VERSION,
  },
];

function makeTransaction(overrides: Partial<Transaction> = {}): Transaction {
  return {
    id: "tx_1",
    date: "2026-01-05",
    description: "Coffee & Tea",
    amount: 120,
    type: "expense",
    categoryId: "cat_food",
    subcategoryId: null,
    paymentMethodId: "pm_cash",
    tags: ["treat"],
    notes: "Café",
    recurringId: null,
    source: "manual",
    dedupeHash: null,
    createdAt: NOW,
    updatedAt: NOW,
    schemaVersion: SCHEMA_VERSION,
    ...overrides,
  };
}

const transactions: Transaction[] = [
  makeTransaction(),
  makeTransaction({ id: "tx_2", date: "2026-01-10", amount: 5000, type: "income", categoryId: "cat_salary", description: "Salary" }),
  makeTransaction({ id: "tx_3", date: "2026-02-01", amount: 80, description: "February coffee" }),
];

function decode(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes);
}

describe("Excel export", () => {
  it("creates a ZIP-based xlsx workbook with the expected sheets", () => {
    const result = buildExcelExport({
      transactions,
      categories,
      paymentMethods,
      scope: "month",
      month: "2026-01",
      currency: "INR",
    });

    expect(result.filename).toBe("budgit-transactions-2026-01.xlsx");
    expect(result.transactionCount).toBe(2);
    expect(result.bytes[0]).toBe(0x50);
    expect(result.bytes[1]).toBe(0x4b);
    expect(result.bytes[2]).toBe(0x03);
    expect(result.bytes[3]).toBe(0x04);

    const text = decode(result.bytes);
    expect(text).toContain("xl/workbook.xml");
    expect(text).toContain("Summary");
    expect(text).toContain("Transactions");
    expect(text).toContain("Category breakdown");
    expect(text).toContain("Food &amp; Dining");
    expect(text).toContain("Coffee &amp; Tea");
    expect(text).toContain("120");
  });

  it("filters a yearly export and includes every month", () => {
    const result = buildExcelExport({
      transactions,
      categories,
      paymentMethods,
      scope: "year",
      year: 2026,
    });

    expect(result.filename).toBe("budgit-transactions-2026.xlsx");
    expect(result.transactionCount).toBe(3);
    const text = decode(result.bytes);
    expect(text).toContain("February coffee");
  });

  it("handles an empty period without throwing", () => {
    const result = buildExcelExport({
      transactions: [],
      categories,
      paymentMethods,
      scope: "month",
      month: "2025-01",
    });
    expect(result.transactionCount).toBe(0);
    expect(result.bytes.length).toBeGreaterThan(0);
  });
});
