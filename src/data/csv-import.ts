/**
 * CSV import planning and execution.
 *
 * The parser in `csv.ts` is intentionally pure. This module adds everything
 * that needs the database: matching against existing categories, de-duplicating
 * against records already stored, and writing the accepted rows atomically.
 *
 * Splitting preview from apply is what lets the UI show "42 ready, 3 duplicates,
 * 1 unreadable row" and only then touch IndexedDB.
 */

import { db } from "@/data/db";
import type { Category, Transaction } from "@/domain/types";
import { SCHEMA_VERSION } from "@/domain/types";
import {
  partitionDuplicates,
  dedupeHashFor,
  transactionSignature,
  type DuplicateCheckResult,
} from "@/domain/dedupe";
import { createId } from "@/lib/id";
import { nowISO } from "@/lib/date";
import {
  parseTransactionsCsv,
  type CsvImportRowResult,
  type CsvNewCategory,
  type CsvImportResult,
} from "./csv";
import { categoriesRepo, paymentMethodsRepo } from "./repositories";

export interface CsvImportPlan {
  /** Every readable row, including duplicates. */
  parsed: Transaction[];
  /** Rows that are safe to insert (duplicates removed). */
  unique: Transaction[];
  /** Rows that look like an existing record or a repeat inside the file. */
  duplicates: DuplicateCheckResult<Transaction>["duplicates"];
  newCategories: CsvNewCategory[];
  errors: CsvImportRowResult[];
  totalRows: number;
}

export interface CsvImportApplyResult {
  transactions: number;
  categories: number;
  duplicatesSkipped: number;
}

export interface ApplyCsvOptions {
  /**
   * Duplicates are skipped by default. The user can opt in to importing them
   * after seeing the count in the preview.
   */
  includeDuplicates?: boolean;
}

function remapCollidingIds(rows: Transaction[], existingIds: Set<string>): void {
  const used = new Set(existingIds);
  for (const row of rows) {
    if (used.has(row.id)) row.id = createId("tx");
    used.add(row.id);
  }
}

/** Parse a CSV and work out exactly what an import would do, without writing. */
export async function buildCsvImportPlan(text: string): Promise<CsvImportPlan> {
  const [categories, paymentMethods, existing] = await Promise.all([
    categoriesRepo.all(),
    paymentMethodsRepo.all(),
    db.transactions.toArray(),
  ]);

  const parsed: CsvImportResult = parseTransactionsCsv(text, {
    categories,
    paymentMethods,
    createMissingCategories: true,
  });

  // Use both stored hashes and computed signatures so records restored from a
  // backup without a `dedupeHash` still participate in duplicate detection.
  const existingHashes = new Set(
    existing
      .map((transaction) => transaction.dedupeHash)
      .filter((hash): hash is string => typeof hash === "string" && hash.length > 0),
  );
  const existingSignatures = new Set(existing.map((transaction) => transactionSignature(transaction)));
  const { unique, duplicates } = partitionDuplicates(
    parsed.transactions,
    existingHashes,
    existingSignatures,
  );

  // Never overwrite an existing record because a spreadsheet reused its id.
  remapCollidingIds(parsed.transactions, new Set(existing.map((transaction) => transaction.id)));

  return {
    parsed: parsed.transactions,
    unique,
    duplicates,
    newCategories: parsed.newCategories,
    errors: parsed.errors,
    totalRows: parsed.totalRows,
  };
}

/**
 * Write an accepted import in a single transaction. Category names that already
 * exist are reused instead of duplicated, and rows pointing at newly created
 * categories are re-pointed at the surviving id.
 */
export async function applyCsvImportPlan(
  plan: CsvImportPlan,
  options: ApplyCsvOptions = {},
): Promise<CsvImportApplyResult> {
  const includeDuplicates = options.includeDuplicates ?? false;
  const rows = includeDuplicates ? plan.parsed : plan.unique;
  const duplicatesSkipped = includeDuplicates ? 0 : plan.duplicates.length;
  const usedCategoryIds = new Set(rows.map((row) => row.categoryId));
  const wantedCategories = plan.newCategories.filter((category) => usedCategoryIds.has(category.id));

  if (rows.length === 0) {
    return { transactions: 0, categories: 0, duplicatesSkipped };
  }

  let createdCategories = 0;

  await db.transaction("rw", [db.categories, db.transactions], async () => {
    const existing = await db.categories.toArray();
    const byName = new Map(existing.map((category) => [category.name.trim().toLowerCase(), category]));
    const remap = new Map<string, string>();
    const toCreate: Category[] = [];
    let nextOrder = existing.reduce((max, category) => Math.max(max, category.order), -1) + 1;
    const now = nowISO();

    for (const category of wantedCategories) {
      const match = byName.get(category.name.trim().toLowerCase());
      if (match) {
        remap.set(category.id, match.id);
        continue;
      }
      const record: Category = {
        id: category.id,
        name: category.name,
        type: category.type,
        parentId: null,
        icon: null,
        color: null,
        isSystem: false,
        archivedAt: null,
        order: nextOrder,
        createdAt: now,
        updatedAt: now,
        schemaVersion: SCHEMA_VERSION,
      };
      nextOrder += 1;
      toCreate.push(record);
      byName.set(record.name.trim().toLowerCase(), record);
    }

    if (remap.size > 0) {
      for (const row of rows) {
        const mapped = remap.get(row.categoryId);
        if (mapped) {
          row.categoryId = mapped;
          row.dedupeHash = dedupeHashFor(row);
        }
      }
    }

    if (toCreate.length > 0) await db.categories.bulkPut(toCreate);
    await db.transactions.bulkPut(rows);
    createdCategories = toCreate.length;
  });

  return {
    transactions: rows.length,
    categories: createdCategories,
    duplicatesSkipped,
  };
}
