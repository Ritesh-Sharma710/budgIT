import { beforeEach, describe, expect, it } from "vitest";
import type { Transaction } from "@/domain/types";
import { SCHEMA_VERSION } from "@/domain/types";
import { seedCategories } from "./defaults";
import { db } from "./db";
import {
  clearAll,
  computeBackupDigest,
  countsByTable,
  exportAll,
  importAll,
  previewImport,
  serializeBackup,
  validateBackup,
  type BackupData,
  type BackupPayload,
} from "./backup";
import { transactionsRepo } from "./repositories";

const NOW = "2026-01-01T00:00:00.000Z";

function emptyData(overrides: Partial<BackupData> = {}): BackupData {
  return {
    transactions: [],
    categories: [],
    paymentMethods: [],
    budgets: [],
    categoryBudgets: [],
    goals: [],
    goalContributions: [],
    recurring: [],
    settings: [],
    ...overrides,
  };
}

function makePayload(overrides: Partial<BackupData> = {}): BackupPayload {
  return {
    app: "budgIT",
    schemaVersion: SCHEMA_VERSION,
    exportedAt: NOW,
    counts: {},
    data: emptyData(overrides),
  };
}

function makeTransaction(overrides: Partial<Transaction> = {}): Transaction {
  return {
    id: "tx_1",
    date: "2026-01-05",
    description: "Coffee",
    amount: 120,
    type: "expense",
    categoryId: "cat_food",
    subcategoryId: null,
    paymentMethodId: "pm_cash",
    tags: [],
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

beforeEach(async () => {
  await clearAll();
});

describe("exportAll", () => {
  it("includes every table and accurate counts", async () => {
    await db.transactions.bulkPut([makeTransaction(), makeTransaction({ id: "tx_2" })]);

    const payload = await exportAll();

    expect(payload.app).toBe("budgIT");
    expect(payload.schemaVersion).toBe(SCHEMA_VERSION);
    expect(payload.integrity?.algorithm).toBe("fnv1a-64");
    expect(payload.integrity?.digest).toHaveLength(16);
    expect(Object.keys(payload.data)).toHaveLength(9);
    expect(payload.counts.transactions).toBe(2);
    expect(payload.counts.categories).toBe(0);
    expect(payload.data.transactions).toHaveLength(2);
  });

  it("round-trips through serialization and validation", async () => {
    await db.transactions.put(makeTransaction());
    const payload = await exportAll();

    const roundTripped: unknown = JSON.parse(serializeBackup(payload));
    const validation = validateBackup(roundTripped);

    expect(validation.ok).toBe(true);
    expect(validation.errors).toEqual([]);
    expect(validation.payload?.data.transactions).toHaveLength(1);
    expect(validation.payload?.data.transactions[0].description).toBe("Coffee");
  });
});

describe("validateBackup", () => {
  it("rejects values that are not objects", () => {
    expect(validateBackup(null).ok).toBe(false);
    expect(validateBackup("nope").ok).toBe(false);
  });

  it("requires a data section", () => {
    const result = validateBackup({ app: "budgIT" });
    expect(result.ok).toBe(false);
    expect(result.errors.join(" ")).toMatch(/data/i);
  });

  it("refuses backups created by a newer schema", () => {
    const result = validateBackup({ ...makePayload(), schemaVersion: SCHEMA_VERSION + 1 });
    expect(result.ok).toBe(false);
    expect(result.errors[0]).toMatch(/newer/i);
  });

  it("warns about files that did not come from budgIT", () => {
    const result = validateBackup({ ...makePayload(), app: "something-else" });
    expect(result.ok).toBe(true);
    expect(result.warnings.join(" ")).toMatch(/not created by budgIT/i);
  });

  it("rejects transactions with invalid dates or types", () => {
    const result = validateBackup(
      makePayload({
        transactions: [
          makeTransaction({ id: "tx_bad_date", date: "not-a-date" }),
          makeTransaction({ id: "tx_bad_type", type: "gift" as Transaction["type"] }),
        ],
      }),
    );

    expect(result.ok).toBe(false);
    expect(result.errors.join(" ")).toMatch(/2 transaction/);
  });

  it("warns about transactions whose categories are missing", () => {
    const result = validateBackup(
      makePayload({
        categories: seedCategories(),
        transactions: [makeTransaction({ categoryId: "cat_missing" })],
      }),
    );

    expect(result.ok).toBe(true);
    expect(result.warnings.join(" ")).toMatch(/reference categories/i);
  });
});

describe("previewImport", () => {
  it("counts new records without writing anything", async () => {
    const preview = await previewImport(makePayload({ transactions: [makeTransaction()] }));

    expect(preview.newRecords).toBe(1);
    expect(preview.updatedRecords).toBe(0);
    expect(preview.incoming.transactions).toBe(1);
    expect(preview.current.transactions).toBe(0);
    expect(await db.transactions.count()).toBe(0);
  });

  it("reports conflicts when timestamps differ", async () => {
    await db.transactions.put(
      makeTransaction({ description: "Local", updatedAt: "2026-06-01T00:00:00.000Z" }),
    );

    const preview = await previewImport(
      makePayload({
        transactions: [
          makeTransaction({ description: "Backup", updatedAt: "2026-01-01T00:00:00.000Z" }),
        ],
      }),
    );

    expect(preview.newRecords).toBe(0);
    expect(preview.updatedRecords).toBe(1);
    expect(preview.conflicts).toEqual([{ table: "transactions", id: "tx_1" }]);
    expect(preview.warnings.join(" ")).toMatch(/newer copy wins/i);
  });
});

describe("importAll", () => {
  it("merges records into an empty database", async () => {
    const result = await importAll(makePayload({ transactions: [makeTransaction()] }), "merge");

    expect(result.strategy).toBe("merge");
    expect(result.imported.transactions).toBe(1);
    expect(await db.transactions.count()).toBe(1);
  });

  it("keeps the newer copy when merging the same id", async () => {
    await db.transactions.put(
      makeTransaction({ description: "Local newer", updatedAt: "2026-06-01T00:00:00.000Z" }),
    );

    await importAll(
      makePayload({
        transactions: [
          makeTransaction({ description: "Backup older", updatedAt: "2026-01-01T00:00:00.000Z" }),
        ],
      }),
      "merge",
    );
    expect((await db.transactions.get("tx_1"))?.description).toBe("Local newer");

    await importAll(
      makePayload({
        transactions: [
          makeTransaction({ description: "Backup newest", updatedAt: "2027-01-01T00:00:00.000Z" }),
        ],
      }),
      "merge",
    );
    expect((await db.transactions.get("tx_1"))?.description).toBe("Backup newest");
  });

  it("replaces everything when asked", async () => {
    await db.transactions.put(makeTransaction({ id: "tx_old" }));

    const result = await importAll(
      makePayload({ transactions: [makeTransaction({ id: "tx_new" })] }),
      "replace",
    );

    expect(result.strategy).toBe("replace");
    expect(await db.transactions.count()).toBe(1);
    expect(await db.transactions.get("tx_old")).toBeUndefined();
    expect(await db.transactions.get("tx_new")).toBeDefined();
  });
});

describe("integrity checks", () => {
  it("accepts a matching checksum and rejects a modified file", () => {
    const payload = makePayload({ transactions: [makeTransaction()] });
    const withIntegrity = {
      ...payload,
      integrity: {
        algorithm: "fnv1a-64" as const,
        digest: computeBackupDigest({ schemaVersion: payload.schemaVersion, data: payload.data }),
      },
    };

    expect(validateBackup(withIntegrity).ok).toBe(true);

    const tampered = {
      ...withIntegrity,
      data: {
        ...withIntegrity.data,
        transactions: [makeTransaction({ description: "Changed after export" })],
      },
    };
    const result = validateBackup(tampered);
    expect(result.ok).toBe(false);
    expect(result.errors.join(" ")).toMatch(/integrity/i);
  });

  it("warns when an older backup has no checksum", () => {
    const result = validateBackup(makePayload());
    expect(result.warnings.join(" ")).toMatch(/integrity checksum/i);
  });
});

describe("duplicate handling", () => {
  it("detects and skips duplicates on merge", async () => {
    await db.transactions.put(
      makeTransaction({ id: "tx_local", dedupeHash: "same-signature" }),
    );
    const incoming = makeTransaction({ id: "tx_backup", dedupeHash: "same-signature" });

    const preview = await previewImport(makePayload({ transactions: [incoming] }));
    expect(preview.duplicateRecords).toBe(1);

    const result = await importAll(makePayload({ transactions: [incoming] }), "merge");
    expect(result.skippedDuplicates).toBe(1);
    expect(await db.transactions.count()).toBe(1);
    expect(await db.transactions.get("tx_backup")).toBeUndefined();
  });

  it("keeps duplicate records exactly as backed up on replace", async () => {
    await db.transactions.put(
      makeTransaction({ id: "tx_local", dedupeHash: "same-signature" }),
    );
    const incoming = makeTransaction({ id: "tx_backup", dedupeHash: "same-signature" });

    const result = await importAll(makePayload({ transactions: [incoming] }), "replace");
    expect(result.skippedDuplicates).toBe(0);
    expect(await db.transactions.count()).toBe(1);
    expect(await db.transactions.get("tx_backup")).toBeDefined();
  });
});

describe("persistence", () => {
  it("keeps records across a database close and reopen", async () => {
    const created = await transactionsRepo.create({
      date: "2026-01-05",
      description: "Survives reload",
      amount: 99,
      type: "expense",
      categoryId: "cat_food",
      subcategoryId: null,
      paymentMethodId: "pm_cash",
      tags: [],
      notes: null,
      recurringId: null,
      source: "manual",
    });

    db.close();
    await db.open();

    const reloaded = await transactionsRepo.byId(created.id);
    expect(reloaded?.description).toBe("Survives reload");
    expect(reloaded?.amount).toBe(99);
  });

  it("clears every table on request", async () => {
    await db.transactions.put(makeTransaction());
    expect((await countsByTable()).transactions).toBe(1);

    await clearAll();

    const counts = await countsByTable();
    expect(counts.transactions).toBe(0);
    expect(counts.categories).toBe(0);
  });
});
