/**
 * CSV import / export.
 *
 * The export is a flat, human-readable table that opens cleanly in Excel and
 * Google Sheets. The importer is deliberately forgiving about headers and date
 * formats but strict about amounts and transaction types, and it reports every
 * row it could not read instead of dropping data silently.
 */

import Papa from "papaparse";
import type { Category, CategoryType, PaymentMethod, Transaction, TransactionType } from "@/domain/types";
import { SCHEMA_VERSION, TRANSACTION_TYPES } from "@/domain/types";
import { dedupeHashFor } from "@/domain/dedupe";
import { createId } from "@/lib/id";
import { isValidISODate, nowISO, toISODate } from "@/lib/date";
import { parseAmount, roundCurrency } from "@/lib/money";

export const CSV_HEADERS = [
  "id",
  "date",
  "description",
  "amount",
  "type",
  "category",
  "subcategory",
  "paymentMethod",
  "tags",
  "notes",
] as const;

export function transactionsToCsv(
  transactions: Transaction[],
  categories: Category[],
  paymentMethods: PaymentMethod[],
): string {
  const catById = new Map(categories.map((c) => [c.id, c]));
  const pmById = new Map(paymentMethods.map((p) => [p.id, p]));

  const rows = transactions.map((tx) => {
    const category = catById.get(tx.categoryId);
    const parent = category?.parentId ? catById.get(category.parentId) : undefined;
    return {
      id: tx.id,
      date: tx.date,
      description: tx.description,
      amount: tx.amount.toFixed(2),
      type: tx.type,
      category: parent ? parent.name : category?.name ?? "",
      subcategory: parent ? category?.name ?? "" : "",
      paymentMethod: pmById.get(tx.paymentMethodId)?.name ?? "",
      tags: tx.tags.join("; "),
      notes: tx.notes ?? "",
    };
  });

  return Papa.unparse(rows, { columns: [...CSV_HEADERS] });
}

/* -------------------------------------------------------------------------- */
/* Import                                                                       */
/* -------------------------------------------------------------------------- */

export interface CsvImportOptions {
  categories: Category[];
  paymentMethods: PaymentMethod[];
  /** When true, unknown category names become new categories. */
  createMissingCategories?: boolean;
}

export interface CsvImportRowResult {
  row: number;
  errors: string[];
}

/** A category the importer had to invent for an unknown name. */
export interface CsvNewCategory {
  id: string;
  name: string;
  type: CategoryType;
}

export interface CsvImportResult {
  /** Fully formed records (ids, timestamps, hashes) ready to persist. */
  transactions: Transaction[];
  errors: CsvImportRowResult[];
  newCategories: CsvNewCategory[];
  totalRows: number;
}

const HEADER_ALIASES: Record<string, string> = {
  date: "date",
  transactiondate: "date",
  description: "description",
  desc: "description",
  details: "description",
  narration: "description",
  amount: "amount",
  value: "amount",
  type: "type",
  transactiontype: "type",
  category: "category",
  subcategory: "subcategory",
  paymentmethod: "paymentMethod",
  method: "paymentMethod",
  account: "paymentMethod",
  tags: "tags",
  notes: "notes",
  note: "notes",
  memo: "notes",
};

function normalizeHeader(header: string): string {
  const key = header.trim().replace(/^\uFEFF/, "").toLowerCase().replace(/[^a-z]/g, "");
  return HEADER_ALIASES[key] ?? header.trim();
}

function slug(value: string): string {
  return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
}


/** Accepts ISO, `DD/MM/YYYY` and `DD-MM-YYYY`, plus ISO date-times. */
export function parseFlexibleDate(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const raw = String(value).trim();
  if (!raw) return null;

  if (/^\d{4}-\d{2}-\d{2}/.test(raw)) {
    const iso = raw.slice(0, 10);
    if (isValidISODate(iso)) return iso;
  }

  const match = raw.match(/^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{2,4})$/);
  if (match) {
    const day = Number(match[1]);
    const month = Number(match[2]);
    let year = Number(match[3]);
    if (year < 100) year += year < 70 ? 2000 : 1900;
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      const iso = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
      if (isValidISODate(iso)) return iso;
    }
  }

  const parsed = new Date(raw);
  if (!Number.isNaN(parsed.getTime())) return toISODate(parsed);
  return null;
}

function normalizeType(value: string, categories: Category[], categoryId: string | null): TransactionType {
  const raw = slug(value);
  const direct = TRANSACTION_TYPES.find((t) => t === raw);
  if (direct) return direct;

  const aliases: Record<string, TransactionType> = {
    credit: "income",
    inflow: "income",
    deposit: "income",
    debit: "expense",
    outflow: "expense",
    withdrawal: "expense",
    spend: "expense",
    saving: "savings_contribution",
    savings: "savings_contribution",
    investment: "investment_contribution",
    invest: "investment_contribution",
    xfer: "transfer",
  };
  if (aliases[raw]) return aliases[raw];

  // Fall back to the category's own type so a missing column still works.
  const category = categories.find((c) => c.id === categoryId);
  if (category) {
    if (category.type === "income") return "income";
    if (category.type === "savings") return "savings_contribution";
    if (category.type === "investment") return "investment_contribution";
  }
  return "expense";
}

function categoryTypeFor(type: TransactionType): CategoryType {
  switch (type) {
    case "income":
      return "income";
    case "savings_contribution":
      return "savings";
    case "investment_contribution":
      return "investment";
    default:
      return "expense";
  }
}

/** Pick a sensible existing category when the row has no category column. */
function fallbackCategoryId(categories: Category[], type: TransactionType): string {
  const wanted = categoryTypeFor(type);
  const candidates = categories.filter((c) => c.type === wanted && !c.archivedAt);
  const preferred = candidates.find((c) => /^other(\s|$)/i.test(c.name)) ?? candidates[0];
  return preferred?.id ?? "";
}

/**
 * Parse a CSV file into ready-to-persist transactions.
 *
 * Unknown category names are resolved up-front to deterministic new category
 * ids, so the rows that reference them stay valid once the categories are
 * written. Subcategory columns are honoured too, which keeps an
 * export → import round trip lossless.
 */
export function parseTransactionsCsv(text: string, options: CsvImportOptions): CsvImportResult {
  const parsed = Papa.parse<Record<string, unknown>>(text.replace(/^\uFEFF/, "").trim(), {
    header: true,
    skipEmptyLines: "greedy",
    transformHeader: normalizeHeader,
  });

  const errors: CsvImportRowResult[] = [];
  const transactions: Transaction[] = [];
  const newCategories: CsvNewCategory[] = [];

  const catByName = new Map(options.categories.map((c) => [c.name.trim().toLowerCase(), c]));
  const pmByName = new Map(options.paymentMethods.map((p) => [p.name.trim().toLowerCase(), p]));

  const now = nowISO();

  // Surface structural CSV problems (bad quoting, undetectable delimiter, …).
  for (const problem of parsed.errors ?? []) {
    if (problem.type === "FieldMismatch") continue;
    errors.push({
      row: typeof problem.row === "number" ? problem.row + 2 : 1,
      errors: [problem.message || "Malformed CSV row."],
    });
  }

  (parsed.data ?? []).forEach((row, i) => {
    const rowNumber = i + 2; // +1 header, +1 for 1-based
    const rowErrors: string[] = [];

    const date = parseFlexibleDate(row.date);
    if (!date) rowErrors.push("Missing or unreadable date.");

    const rawAmount = row.amount;
    const amount = Math.abs(parseAmount(rawAmount === undefined || rawAmount === null ? "" : String(rawAmount)));
    if (!Number.isFinite(amount) || amount === 0) rowErrors.push("Amount must be a non-zero number.");

    const description = String(row.description ?? "").trim();
    if (!description) rowErrors.push("Description is required.");

    const parentName = String(row.category ?? "").trim();
    const subcategoryName = String(row.subcategory ?? "").trim();

    // Prefer the subcategory: transaction records point at the child category.
    let category = subcategoryName ? catByName.get(subcategoryName.toLowerCase()) : undefined;
    if (!category && parentName) category = catByName.get(parentName.toLowerCase());
    // An unknown subcategory with a known parent falls back to the parent.
    const newCategoryName = category ? "" : subcategoryName || parentName;

    let categoryId = category?.id ?? "";
    const type = normalizeType(String(row.type ?? ""), options.categories, categoryId || null);

    if (!categoryId && newCategoryName) {
      if (options.createMissingCategories) {
        const key = newCategoryName.toLowerCase();
        const existingNew = newCategories.find((c) => c.name.toLowerCase() === key);
        if (existingNew) {
          categoryId = existingNew.id;
        } else {
          const created: CsvNewCategory = {
            id: createId("cat"),
            name: newCategoryName,
            type: categoryTypeFor(type),
          };
          newCategories.push(created);
          categoryId = created.id;
        }
      } else {
        rowErrors.push(`Unknown category "${newCategoryName}".`);
      }
    }

    if (!categoryId) {
      categoryId = fallbackCategoryId(options.categories, type);
    }
    if (!categoryId) {
      rowErrors.push("The transaction has no category and none could be inferred.");
    }

    const subcategory = subcategoryName ? catByName.get(subcategoryName.toLowerCase()) : undefined;
    const pmName = String(row.paymentMethod ?? "").trim();
    let paymentMethod = pmName ? pmByName.get(pmName.toLowerCase()) : undefined;
    if (!paymentMethod) paymentMethod = options.paymentMethods.find((p) => p.id === "pm_other");

    if (rowErrors.length > 0) {
      errors.push({ row: rowNumber, errors: rowErrors });
      return;
    }

    const categoryIdResolved = categoryId;
    transactions.push({
      id: typeof row.id === "string" && row.id.trim() ? row.id.trim() : createId("tx"),
      date: date as string,
      description,
      amount: roundCurrency(amount),
      type,
      categoryId: categoryIdResolved,
      subcategoryId: subcategory && subcategory.id !== categoryIdResolved ? subcategory.id : null,
      paymentMethodId: paymentMethod?.id ?? "pm_other",
      tags: String(row.tags ?? "")
        .split(/[;,]/)
        .map((t) => t.trim())
        .filter(Boolean),
      notes: String(row.notes ?? "").trim() || null,
      recurringId: null,
      source: "csv",
      dedupeHash: dedupeHashFor({
        date: date as string,
        type,
        amount: roundCurrency(amount),
        categoryId: categoryIdResolved,
        description,
      }),
      createdAt: now,
      updatedAt: now,
      schemaVersion: SCHEMA_VERSION,
    });
  });

  return { transactions, errors, newCategories, totalRows: parsed.data?.length ?? 0 };
}
