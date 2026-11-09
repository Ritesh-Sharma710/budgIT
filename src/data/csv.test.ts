import { describe, expect, it } from "vitest";
import type { Category, CategoryType, PaymentMethod, Transaction } from "@/domain/types";
import { SCHEMA_VERSION } from "@/domain/types";
import { dedupeHashFor } from "@/domain/dedupe";
import { parseTransactionsCsv, transactionsToCsv } from "./csv";

const NOW = "2026-01-01T00:00:00.000Z";

function makeCategory(
  id: string,
  name: string,
  type: CategoryType,
  parentId: string | null = null,
): Category {
  return {
    id,
    name,
    type,
    parentId,
    icon: null,
    color: null,
    isSystem: true,
    archivedAt: null,
    order: 0,
    createdAt: NOW,
    updatedAt: NOW,
    schemaVersion: SCHEMA_VERSION,
  };
}

function makePaymentMethod(id: string, name: string): PaymentMethod {
  return { id, name, isSystem: true, archivedAt: null, createdAt: NOW, updatedAt: NOW, schemaVersion: SCHEMA_VERSION };
}

const CATEGORIES: Category[] = [
  makeCategory("cat_food", "Food & Dining", "expense"),
  makeCategory("cat_coffee", "Coffee", "expense", "cat_food"),
  makeCategory("cat_other_expense", "Other", "expense"),
  makeCategory("cat_salary", "Salary", "income"),
  makeCategory("cat_other_income", "Other income", "income"),
];

const PAYMENT_METHODS: PaymentMethod[] = [
  makePaymentMethod("pm_cash", "Cash"),
  makePaymentMethod("pm_upi", "UPI"),
  makePaymentMethod("pm_other", "Other"),
];

function makeTransaction(overrides: Partial<Transaction> = {}): Transaction {
  return {
    id: "tx_1",
    date: "2026-01-05",
    description: "Filter coffee",
    amount: 120.5,
    type: "expense",
    categoryId: "cat_coffee",
    subcategoryId: null,
    paymentMethodId: "pm_cash",
    tags: ["morning", "work"],
    notes: "With a colleague",
    recurringId: null,
    source: "manual",
    dedupeHash: null,
    createdAt: NOW,
    updatedAt: NOW,
    schemaVersion: SCHEMA_VERSION,
    ...overrides,
  };
}

describe("transactionsToCsv", () => {
  it("writes the documented column order", () => {
    const csv = transactionsToCsv([makeTransaction()], CATEGORIES, PAYMENT_METHODS);
    expect(csv.split(/\r?\n/)[0]).toBe(
      "id,date,description,amount,type,category,subcategory,paymentMethod,tags,notes",
    );
  });
});

describe("parseTransactionsCsv", () => {
  it("round-trips an exported file, including subcategories and tags", () => {
    const original = makeTransaction();
    const csv = transactionsToCsv([original], CATEGORIES, PAYMENT_METHODS);

    const result = parseTransactionsCsv(csv, {
      categories: CATEGORIES,
      paymentMethods: PAYMENT_METHODS,
    });

    expect(result.errors).toEqual([]);
    expect(result.transactions).toHaveLength(1);
    const imported = result.transactions[0];
    expect(imported.id).toBe("tx_1");
    expect(imported.date).toBe("2026-01-05");
    expect(imported.description).toBe("Filter coffee");
    expect(imported.amount).toBe(120.5);
    expect(imported.type).toBe("expense");
    expect(imported.categoryId).toBe("cat_coffee");
    expect(imported.paymentMethodId).toBe("pm_cash");
    expect(imported.tags).toEqual(["morning", "work"]);
    expect(imported.notes).toBe("With a colleague");
    expect(imported.dedupeHash).toBe(dedupeHashFor(original));
  });

  it("accepts header aliases, a BOM, Indian amount grouping and DD/MM/YYYY dates", () => {
    const csv = [
      "\uFEFFTransaction Date,Details,Value,Type,Account",
      '05/01/2026,Diwali bonus,"₹1,20,000.50",income,Cash',
    ].join("\n");

    const result = parseTransactionsCsv(csv, {
      categories: CATEGORIES,
      paymentMethods: PAYMENT_METHODS,
    });

    expect(result.errors).toEqual([]);
    expect(result.transactions).toHaveLength(1);
    expect(result.transactions[0]).toMatchObject({
      date: "2026-01-05",
      description: "Diwali bonus",
      amount: 120000.5,
      type: "income",
      paymentMethodId: "pm_cash",
    });
  });

  it("creates unknown categories with real ids and reuses them across rows", () => {
    const csv = [
      "date,description,amount,type,category,paymentMethod",
      "2026-02-01,Vet visit,1500,expense,Pets,Cash",
      "2026-02-02,Pet food,800,expense,Pets,UPI",
    ].join("\n");

    const result = parseTransactionsCsv(csv, {
      categories: CATEGORIES,
      paymentMethods: PAYMENT_METHODS,
      createMissingCategories: true,
    });

    expect(result.errors).toEqual([]);
    expect(result.newCategories).toHaveLength(1);
    const created = result.newCategories[0];
    expect(created.name).toBe("Pets");
    expect(created.type).toBe("expense");
    expect(created.id).not.toContain("__pending__");

    expect(result.transactions).toHaveLength(2);
    expect(result.transactions.map((tx) => tx.categoryId)).toEqual([created.id, created.id]);
  });

  it("derives a new category's type from the transaction type", () => {
    const csv = [
      "date,description,amount,type,category,paymentMethod",
      "2026-02-01,Mutual fund SIP,5000,savings_contribution,Vacation fund,Cash",
    ].join("\n");

    const result = parseTransactionsCsv(csv, {
      categories: CATEGORIES,
      paymentMethods: PAYMENT_METHODS,
      createMissingCategories: true,
    });

    expect(result.transactions[0].type).toBe("savings_contribution");
    expect(result.newCategories[0].type).toBe("savings");
  });

  it("falls back to the parent category when a subcategory is unknown", () => {
    const csv = [
      "date,description,amount,type,category,subcategory,paymentMethod",
      "2026-02-01,Lunch,250,expense,Food & Dining,Unknown child,Cash",
    ].join("\n");

    const result = parseTransactionsCsv(csv, {
      categories: CATEGORIES,
      paymentMethods: PAYMENT_METHODS,
      createMissingCategories: true,
    });

    expect(result.errors).toEqual([]);
    expect(result.transactions[0].categoryId).toBe("cat_food");
    expect(result.newCategories).toHaveLength(0);
  });

  it("reports unknown categories instead of inventing them when creation is off", () => {
    const csv = [
      "date,description,amount,type,category,paymentMethod",
      "2026-02-01,Vet visit,1500,expense,Pets,Cash",
    ].join("\n");

    const result = parseTransactionsCsv(csv, {
      categories: CATEGORIES,
      paymentMethods: PAYMENT_METHODS,
    });

    expect(result.transactions).toEqual([]);
    expect(result.errors).toEqual([{ row: 2, errors: ['Unknown category "Pets".'] }]);
  });

  it("infers the type from an existing category when the type column is absent", () => {
    const csv = ["date,description,amount,category,paymentMethod", "2026-03-01,Salary,90000,Salary,Cash"].join(
      "\n",
    );

    const result = parseTransactionsCsv(csv, {
      categories: CATEGORIES,
      paymentMethods: PAYMENT_METHODS,
    });

    expect(result.errors).toEqual([]);
    expect(result.transactions[0].type).toBe("income");
    expect(result.transactions[0].categoryId).toBe("cat_salary");
  });

  it("uses a sensible default category when the category column is blank", () => {
    const csv = [
      "date,description,amount,type,paymentMethod",
      "2026-04-01,Unlabelled spend,50,expense,Cash",
      "2026-04-02,Unlabelled income,500,income,Cash",
    ].join("\n");

    const result = parseTransactionsCsv(csv, {
      categories: CATEGORIES,
      paymentMethods: PAYMENT_METHODS,
    });

    expect(result.errors).toEqual([]);
    expect(result.transactions.map((tx) => tx.categoryId)).toEqual([
      "cat_other_expense",
      "cat_other_income",
    ]);
  });

  it("keeps valid rows and reports every unreadable row with its line number", () => {
    const csv = [
      "date,description,amount,type,category,paymentMethod",
      "2026-13-40,Bad date,100,expense,Food & Dining,Cash",
      "2026-03-01,,100,expense,Food & Dining,Cash",
      "2026-03-02,Zero amount,0,expense,Food & Dining,Cash",
      "2026-03-03,Good row,100,expense,Food & Dining,Cash",
    ].join("\n");

    const result = parseTransactionsCsv(csv, {
      categories: CATEGORIES,
      paymentMethods: PAYMENT_METHODS,
    });

    expect(result.transactions).toHaveLength(1);
    expect(result.transactions[0].description).toBe("Good row");
    expect(result.errors.map((error) => error.row)).toEqual([2, 3, 4]);
    expect(result.errors[0].errors[0]).toMatch(/date/i);
    expect(result.errors[1].errors[0]).toMatch(/description/i);
    expect(result.errors[2].errors[0]).toMatch(/amount/i);
  });

  it("treats negative amounts as positive magnitudes", () => {
    const csv = [
      "date,description,amount,type,category,paymentMethod",
      "2026-03-04,Refund adjustment,-450,expense,Food & Dining,Cash",
    ].join("\n");

    const result = parseTransactionsCsv(csv, {
      categories: CATEGORIES,
      paymentMethods: PAYMENT_METHODS,
    });

    expect(result.transactions[0].amount).toBe(450);
  });
});
