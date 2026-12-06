/**
 * Minimal, dependency-free `.xlsx` writer for transaction exports.
 *
 * An XLSX file is a ZIP archive of XML parts. Entries are stored uncompressed,
 * which every spreadsheet application accepts and keeps this module small and
 * auditable. Excel exports are deliberately separate from JSON backups and are
 * never described as encrypted.
 */

import type {
  Category,
  MonthKey,
  PaymentMethod,
  Transaction,
  YearKey,
} from "@/domain/types";
import { TRANSACTION_TYPE_META } from "@/domain/constants";
import { monthLabel } from "@/lib/date";
import { roundCurrency } from "@/lib/money";

export type CellValue = string | number | null;

export interface ExcelSheet {
  name: string;
  rows: CellValue[][];
  headerRows?: number[];
}

export interface ExcelExportInput {
  transactions: Transaction[];
  categories: Category[];
  paymentMethods: PaymentMethod[];
  scope: "month" | "year";
  month?: MonthKey;
  year?: YearKey;
  currency?: string;
  countContributionsAsExpenses?: boolean;
}

export interface ExcelExportResult {
  bytes: Uint8Array;
  filename: string;
  transactionCount: number;
}

/* -------------------------------------------------------------------------- */
/* ZIP (stored entries)                                                        */
/* -------------------------------------------------------------------------- */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function writeU16(view: DataView, offset: number, value: number): void {
  view.setUint16(offset, value, true);
}

function writeU32(view: DataView, offset: number, value: number): void {
  view.setUint32(offset, value >>> 0, true);
}

function concatBytes(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const result = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.length;
  }
  return result;
}

function dosDateTime(date = new Date()): { time: number; date: number } {
  const time =
    (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2);
  const dosDate =
    ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  return { time, date: dosDate };
}

interface ZipEntry {
  name: string;
  data: Uint8Array;
}

export function zipStore(entries: ZipEntry[]): Uint8Array {
  const encoder = new TextEncoder();
  const { time, date } = dosDateTime();
  const localChunks: Uint8Array[] = [];
  const centralChunks: Uint8Array[] = [];
  const offsets: number[] = [];
  let localOffset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const crc = crc32(entry.data);
    const local = new Uint8Array(30 + nameBytes.length);
    const localView = new DataView(local.buffer);
    writeU32(localView, 0, 0x04034b50);
    writeU16(localView, 4, 20);
    writeU16(localView, 6, 0x0800);
    writeU16(localView, 8, 0);
    writeU16(localView, 10, time);
    writeU16(localView, 12, date);
    writeU32(localView, 14, crc);
    writeU32(localView, 18, entry.data.length);
    writeU32(localView, 22, entry.data.length);
    writeU16(localView, 26, nameBytes.length);
    writeU16(localView, 28, 0);
    local.set(nameBytes, 30);

    offsets.push(localOffset);
    localChunks.push(local, entry.data);
    localOffset += local.length + entry.data.length;
  }

  let centralSize = 0;
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    const nameBytes = encoder.encode(entry.name);
    const central = new Uint8Array(46 + nameBytes.length);
    const view = new DataView(central.buffer);
    writeU32(view, 0, 0x02014b50);
    writeU16(view, 4, 20);
    writeU16(view, 6, 20);
    writeU16(view, 8, 0x0800);
    writeU16(view, 10, 0);
    writeU16(view, 12, time);
    writeU16(view, 14, date);
    writeU32(view, 16, crc32(entry.data));
    writeU32(view, 20, entry.data.length);
    writeU32(view, 24, entry.data.length);
    writeU16(view, 28, nameBytes.length);
    writeU16(view, 30, 0);
    writeU16(view, 32, 0);
    writeU16(view, 34, 0);
    writeU16(view, 36, 0);
    writeU32(view, 38, 0);
    writeU32(view, 42, offsets[index]);
    central.set(nameBytes, 46);
    centralChunks.push(central);
    centralSize += central.length;
  }

  const end = new Uint8Array(22);
  const endView = new DataView(end.buffer);
  writeU32(endView, 0, 0x06054b50);
  writeU16(endView, 4, 0);
  writeU16(endView, 6, 0);
  writeU16(endView, 8, entries.length);
  writeU16(endView, 10, entries.length);
  writeU32(endView, 12, centralSize);
  writeU32(endView, 16, localOffset);
  writeU16(endView, 20, 0);

  return concatBytes([...localChunks, ...centralChunks, end]);
}

/* -------------------------------------------------------------------------- */
/* XLSX XML                                                                    */
/* -------------------------------------------------------------------------- */

function escapeXml(value: string): string {
  return value
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function columnName(index: number): string {
  let value = index + 1;
  let name = "";
  while (value > 0) {
    const remainder = (value - 1) % 26;
    name = String.fromCharCode(65 + remainder) + name;
    value = Math.floor((value - 1) / 26);
  }
  return name;
}

function cellXml(value: CellValue, reference: string, header: boolean): string {
  const style = header ? ' s="1"' : "";
  if (value === null || value === undefined || value === "") {
    return `<c r="${reference}"${style}/>`;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return `<c r="${reference}"${style}><v>${value}</v></c>`;
  }
  return `<c r="${reference}"${style} t="inlineStr"><is><t xml:space="preserve">${escapeXml(
    String(value),
  )}</t></is></c>`;
}

function sheetXml(sheet: ExcelSheet): string {
  const headerRows = new Set(sheet.headerRows ?? [1]);
  const rows = sheet.rows
    .map((row, rowIndex) => {
      const rowNumber = rowIndex + 1;
      const cells = row
        .map((value, columnIndex) =>
          cellXml(value, `${columnName(columnIndex)}${rowNumber}`, headerRows.has(rowNumber)),
        )
        .join("");
      return `<row r="${rowNumber}">${cells}</row>`;
    })
    .join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows}</sheetData></worksheet>`;
}

const CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
__SHEET_OVERRIDES__
</Types>`;

const ROOT_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>
<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>
<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

function workbookXml(sheets: ExcelSheet[]): string {
  const entries = sheets
    .map(
      (sheet, index) =>
        `<sheet name="${escapeXml(sheet.name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`,
    )
    .join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${entries}</sheets></workbook>`;
}

function workbookRels(sheets: ExcelSheet[]): string {
  const entries = sheets
    .map(
      (_sheet, index) =>
        `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`,
    )
    .join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${entries}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`;
}

export function buildWorkbook(sheets: ExcelSheet[]): Uint8Array {
  const encoder = new TextEncoder();
  const sheetOverrides = sheets
    .map(
      (_sheet, index) =>
        `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
    )
    .join("");

  const entries: ZipEntry[] = [
    { name: "[Content_Types].xml", data: encoder.encode(CONTENT_TYPES.replace("__SHEET_OVERRIDES__", sheetOverrides)) },
    { name: "_rels/.rels", data: encoder.encode(ROOT_RELS) },
    { name: "xl/workbook.xml", data: encoder.encode(workbookXml(sheets)) },
    { name: "xl/_rels/workbook.xml.rels", data: encoder.encode(workbookRels(sheets)) },
    { name: "xl/styles.xml", data: encoder.encode(STYLES) },
  ];

  sheets.forEach((sheet, index) => {
    entries.push({
      name: `xl/worksheets/sheet${index + 1}.xml`,
      data: encoder.encode(sheetXml(sheet)),
    });
  });

  return zipStore(entries);
}

/* -------------------------------------------------------------------------- */
/* Financial export                                                            */
/* -------------------------------------------------------------------------- */

function filteredTransactions(input: ExcelExportInput): Transaction[] {
  const transactions =
    input.scope === "month"
      ? input.transactions.filter((transaction) =>
          transaction.date.startsWith(`${input.month ?? ""}-`),
        )
      : input.transactions.filter((transaction) =>
          transaction.date.startsWith(`${input.year ?? ""}-`),
        );
  return [...transactions].sort((a, b) => {
    if (a.date !== b.date) return a.date < b.date ? -1 : 1;
    return a.description.localeCompare(b.description);
  });
}

function sumByType(transactions: Transaction[], type: Transaction["type"]): number {
  return roundCurrency(
    transactions
      .filter((transaction) => transaction.type === type)
      .reduce((sum, transaction) => sum + transaction.amount, 0),
  );
}

export function buildExcelExport(input: ExcelExportInput): ExcelExportResult {
  const transactions = filteredTransactions(input);
  const categoryById = new Map(input.categories.map((category) => [category.id, category]));
  const methodById = new Map(input.paymentMethods.map((method) => [method.id, method]));
  const currency = input.currency ?? "INR";

  const income = sumByType(transactions, "income");
  const rawExpenses = sumByType(transactions, "expense");
  const savings = sumByType(transactions, "savings_contribution");
  const investments = sumByType(transactions, "investment_contribution");
  const transfers = sumByType(transactions, "transfer");
  const expenses = roundCurrency(
    rawExpenses + (input.countContributionsAsExpenses ? savings + investments : 0),
  );
  const netSavings = roundCurrency(income - expenses);
  const savingsRate = income > 0 ? Math.round((netSavings / income) * 10_000) / 100 : 0;
  const period =
    input.scope === "month" && input.month ? monthLabel(input.month) : String(input.year ?? "");

  const summary: ExcelSheet = {
    name: "Summary",
    headerRows: [1],
    rows: [
      ["Metric", "Value"],
      ["Period", period],
      ["Generated", new Date().toISOString()],
      ["Currency", currency],
      ["Transactions", transactions.length],
      ["Income", income],
      ["Expenses", expenses],
      ["Savings contributions", savings],
      ["Investment contributions", investments],
      ["Transfers", transfers],
      ["Net savings", netSavings],
      ["Savings rate (%)", savingsRate],
    ],
  };

  const transactionRows: CellValue[][] = [
    [
      "Date",
      "Description",
      "Type",
      "Category",
      "Subcategory",
      "Payment method",
      "Amount",
      "Tags",
      "Notes",
    ],
    ...transactions.map((transaction) => {
      const category = categoryById.get(transaction.categoryId);
      const parent = category?.parentId ? categoryById.get(category.parentId) : undefined;
      return [
        transaction.date,
        transaction.description,
        TRANSACTION_TYPE_META[transaction.type]?.label ?? transaction.type,
        parent ? parent.name : category?.name ?? "Uncategorised",
        parent ? category?.name ?? "" : "",
        methodById.get(transaction.paymentMethodId)?.name ?? "",
        roundCurrency(transaction.amount),
        transaction.tags.join("; "),
        transaction.notes ?? "",
      ] satisfies CellValue[];
    }),
  ];

  const categoryTotals = new Map<string, { category: Category | undefined; count: number; total: number }>();
  for (const transaction of transactions) {
    const key = transaction.categoryId || "uncategorised";
    const existing = categoryTotals.get(key) ?? {
      category: categoryById.get(transaction.categoryId),
      count: 0,
      total: 0,
    };
    existing.count += 1;
    existing.total += transaction.amount;
    categoryTotals.set(key, existing);
  }

  const categoryRows: CellValue[][] = [
    ["Category", "Type", "Transactions", "Total"],
    ...[...categoryTotals.values()]
      .sort((a, b) => b.total - a.total)
      .map((entry) => [
        entry.category?.name ?? "Uncategorised",
        entry.category?.type ? entry.category.type : "",
        entry.count,
        roundCurrency(entry.total),
      ] satisfies CellValue[]),
  ];

  const bytes = buildWorkbook([
    summary,
    { name: "Transactions", rows: transactionRows, headerRows: [1] },
    { name: "Category breakdown", rows: categoryRows, headerRows: [1] },
  ]);

  const filename =
    input.scope === "month"
      ? `budgit-transactions-${input.month ?? "month"}.xlsx`
      : `budgit-transactions-${input.year ?? "year"}.xlsx`;

  return { bytes, filename, transactionCount: transactions.length };
}
