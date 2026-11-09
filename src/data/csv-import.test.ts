import { beforeEach, describe, expect, it } from "vitest";
import { SCHEMA_VERSION } from "@/domain/types";
import { db } from "./db";
import { clearAll } from "./backup";
import { ensureSeeded, transactionsRepo } from "./repositories";
import { applyCsvImportPlan, buildCsvImportPlan } from "./csv-import";

const HEADER = "date,description,amount,type,category,paymentMethod,id";

function csv(...rows: string[]): string {
  return [HEADER, ...rows].join("\n");
}

const COFFEE = "2026-01-05,Coffee,120.50,expense,Food & Dining,Cash,";

beforeEach(async () => {
  await clearAll();
  await ensureSeeded();
});

describe("buildCsvImportPlan", () => {
  it("flags repeats inside the file as duplicates", async () => {
    const plan = await buildCsvImportPlan(csv(COFFEE, COFFEE));

    expect(plan.totalRows).toBe(2);
    expect(plan.unique).toHaveLength(1);
    expect(plan.duplicates).toHaveLength(1);
    expect(plan.duplicates[0].matchesExisting).toBe(false);
    expect(plan.errors).toEqual([]);
  });

  it("flags rows that already exist in the database", async () => {
    const plan = await buildCsvImportPlan(csv(COFFEE));
    await applyCsvImportPlan(plan);

    const again = await buildCsvImportPlan(csv(COFFEE));
    expect(again.unique).toHaveLength(0);
    expect(again.duplicates).toHaveLength(1);
    expect(again.duplicates[0].matchesExisting).toBe(true);

    const result = await applyCsvImportPlan(again);
    expect(result).toEqual({ transactions: 0, categories: 0, duplicatesSkipped: 1 });
    expect(await db.transactions.count()).toBe(1);
  });

  it("matches category names case-insensitively", async () => {
    const plan = await buildCsvImportPlan(
      csv("2026-01-06,Chai,20,expense,food & dining,Cash,"),
    );

    expect(plan.errors).toEqual([]);
    expect(plan.newCategories).toEqual([]);
    expect(plan.unique[0].categoryId).toBe("cat_food");
  });

  it("detects duplicates even when the stored record has no hash", async () => {
    const now = "2026-01-01T00:00:00.000Z";
    await db.transactions.put({
      id: "tx_legacy",
      date: "2026-01-05",
      description: "Coffee",
      amount: 120.5,
      type: "expense",
      categoryId: "cat_food",
      subcategoryId: null,
      paymentMethodId: "pm_cash",
      tags: [],
      notes: null,
      recurringId: null,
      source: "manual",
      dedupeHash: null,
      createdAt: now,
      updatedAt: now,
      schemaVersion: SCHEMA_VERSION,
    });

    const plan = await buildCsvImportPlan(csv(COFFEE));
    expect(plan.unique).toHaveLength(0);
    expect(plan.duplicates).toHaveLength(1);
    expect(plan.duplicates[0].matchesExisting).toBe(true);
  });

  it("keeps unreadable rows out of the import but reports them", async () => {
    const plan = await buildCsvImportPlan(
      csv("not-a-date,Broken,10,expense,Food & Dining,Cash,", COFFEE),
    );

    expect(plan.errors).toHaveLength(1);
    expect(plan.errors[0].row).toBe(2);
    expect(plan.unique).toHaveLength(1);

    const result = await applyCsvImportPlan(plan);
    expect(result.transactions).toBe(1);
    expect(await db.transactions.count()).toBe(1);
  });

  it("never overwrites a local record when the spreadsheet reuses its id", async () => {
    const original = await transactionsRepo.create({
      date: "2026-01-01",
      description: "Original",
      amount: 500,
      type: "expense",
      categoryId: "cat_food",
      subcategoryId: null,
      paymentMethodId: "pm_cash",
      tags: [],
      notes: null,
      recurringId: null,
      source: "manual",
    });

    const plan = await buildCsvImportPlan(
      csv(`2026-02-02,New thing,99,expense,Food & Dining,Cash,${original.id}`),
    );

    expect(plan.unique).toHaveLength(1);
    expect(plan.unique[0].id).not.toBe(original.id);

    await applyCsvImportPlan(plan);
    const kept = await transactionsRepo.byId(original.id);
    expect(kept?.description).toBe("Original");
    expect(await db.transactions.count()).toBe(2);
  });
});

describe("applyCsvImportPlan", () => {
  it("writes transactions with CSV provenance and a dedupe hash", async () => {
    const plan = await buildCsvImportPlan(csv(COFFEE));
    await applyCsvImportPlan(plan);

    const stored = (await db.transactions.toArray())[0];
    expect(stored.source).toBe("csv");
    expect(stored.dedupeHash).toBeTruthy();
    expect(stored.amount).toBe(120.5);
  });

  it("creates unknown categories with real ids and links the rows to them", async () => {
    const plan = await buildCsvImportPlan(
      csv("2026-02-01,Vet visit,1500,expense,Pets,Cash,"),
    );
    expect(plan.newCategories).toHaveLength(1);
    const created = plan.newCategories[0];

    const result = await applyCsvImportPlan(plan);
    expect(result).toEqual({ transactions: 1, categories: 1, duplicatesSkipped: 0 });

    const pets = (await db.categories.toArray()).find((category) => category.name === "Pets");
    expect(pets).toBeDefined();
    expect(pets?.type).toBe("expense");

    const stored = (await db.transactions.toArray())[0];
    expect(stored.categoryId).toBe(created.id);
    expect(stored.categoryId).toBe(pets?.id);
    expect(stored.categoryId).not.toContain("__pending__");
  });

  it("imports duplicates only when the user opts in", async () => {
    const plan = await buildCsvImportPlan(csv(COFFEE, COFFEE));
    expect(plan.parsed).toHaveLength(2);
    expect(plan.unique).toHaveLength(1);

    const result = await applyCsvImportPlan(plan, { includeDuplicates: true });
    expect(result).toEqual({ transactions: 2, categories: 0, duplicatesSkipped: 0 });
    expect(await db.transactions.count()).toBe(2);
  });

  it("does nothing for a plan with no rows", async () => {
    const plan = await buildCsvImportPlan(csv("not-a-date,Broken,0,expense,Food & Dining,Cash,"));
    const result = await applyCsvImportPlan(plan);
    expect(result).toEqual({ transactions: 0, categories: 0, duplicatesSkipped: 0 });
    expect(await db.transactions.count()).toBe(0);
  });
});
