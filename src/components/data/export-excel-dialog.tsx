import { useMemo, useState } from "react";
import { toast } from "sonner";
import { FileSpreadsheet } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { buildExcelExport } from "@/data/xlsx";
import { useCategories, usePaymentMethods, useSettings, useTransactions } from "@/state/hooks";
import { currentMonthKey, currentYear, monthLabel } from "@/lib/date";
import { downloadBytes } from "@/lib/download";
import { cn } from "@/lib/utils";

export interface ExportExcelDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

type Scope = "month" | "year";

export function ExportExcelDialog({ open, onOpenChange }: ExportExcelDialogProps) {
  const transactions = useTransactions();
  const categories = useCategories(true);
  const paymentMethods = usePaymentMethods();
  const settings = useSettings();
  const [scope, setScope] = useState<Scope>("month");
  const [month, setMonth] = useState(currentMonthKey());
  const [year, setYear] = useState(String(currentYear()));

  const selectedYear = Number(year);
  const previewCount = useMemo(() => {
    if (scope === "month") {
      return transactions.filter((transaction) => transaction.date.startsWith(`${month}-`)).length;
    }
    return transactions.filter((transaction) =>
      transaction.date.startsWith(`${Number.isFinite(selectedYear) ? selectedYear : 0}-`),
    ).length;
  }, [month, scope, selectedYear, transactions]);

  const handleExport = () => {
    try {
      const result = buildExcelExport({
        transactions,
        categories,
        paymentMethods,
        scope,
        month,
        year: selectedYear,
        currency: settings.currency,
        countContributionsAsExpenses: settings.countContributionsAsExpenses,
      });
      downloadBytes(
        result.bytes,
        result.filename,
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      );
      toast.success(
        result.transactionCount > 0
          ? `Exported ${result.transactionCount} transaction(s) to Excel.`
          : "Exported an Excel workbook with empty tables for this period.",
      );
      onOpenChange(false);
    } catch {
      toast.error("Could not create the Excel file. Nothing was changed.");
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Export Excel workbook</DialogTitle>
          <DialogDescription>
            A `.xlsx` file with a summary, every transaction and a category breakdown. Excel
            exports are separate from JSON backups and are not encrypted.
          </DialogDescription>
        </DialogHeader>

        <DialogBody className="space-y-5">
          <div className="grid gap-2 sm:grid-cols-2">
            <button
              type="button"
              onClick={() => setScope("month")}
              aria-pressed={scope === "month"}
              className={cn(
                "rounded-lg border p-3 text-left transition-colors",
                scope === "month"
                  ? "border-primary bg-primary/5 ring-1 ring-primary/40"
                  : "border-border hover:bg-accent",
              )}
            >
              <span className="block text-sm font-medium">Monthly export</span>
              <span className="mt-0.5 block text-xs text-muted-foreground">
                One calendar month of transactions and category totals.
              </span>
            </button>
            <button
              type="button"
              onClick={() => setScope("year")}
              aria-pressed={scope === "year"}
              className={cn(
                "rounded-lg border p-3 text-left transition-colors",
                scope === "year"
                  ? "border-primary bg-primary/5 ring-1 ring-primary/40"
                  : "border-border hover:bg-accent",
              )}
            >
              <span className="block text-sm font-medium">Yearly export</span>
              <span className="mt-0.5 block text-xs text-muted-foreground">
                Every transaction in the year, with annual category totals.
              </span>
            </button>
          </div>

          {scope === "month" ? (
            <div className="space-y-1.5">
              <Label htmlFor="excel-month">Month</Label>
              <Input
                id="excel-month"
                type="month"
                value={month}
                onChange={(event) => setMonth(event.target.value || currentMonthKey())}
              />
              <p className="text-xs text-muted-foreground">
                {monthLabel(month)} · {previewCount} transaction(s)
              </p>
            </div>
          ) : (
            <div className="space-y-1.5">
              <Label htmlFor="excel-year">Year</Label>
              <Input
                id="excel-year"
                type="number"
                min={2000}
                max={2100}
                value={year}
                onChange={(event) => setYear(event.target.value)}
              />
              <p className="text-xs text-muted-foreground">
                {previewCount} transaction(s) in {year || "this year"}
              </p>
            </div>
          )}

          <div className="flex items-start gap-2 rounded-lg border border-border bg-muted/30 p-3 text-xs text-muted-foreground">
            <FileSpreadsheet className="mt-0.5 size-4 shrink-0 text-primary" />
            <p>
              Sheets: Summary, Transactions and Category breakdown. Amounts use{" "}
              <Badge variant="outline">{settings.currency}</Badge> and open as numbers in Excel,
              LibreOffice or Google Sheets.
            </p>
          </div>
        </DialogBody>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="button" onClick={handleExport}>
            <FileSpreadsheet className="size-4" />
            Export Excel
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
