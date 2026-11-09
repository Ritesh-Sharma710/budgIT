import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { AlertTriangle, FileSpreadsheet, PlusCircle } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { applyCsvImportPlan, type CsvImportPlan } from "@/data/csv-import";

export interface CsvImportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  fileName: string;
  plan: CsvImportPlan | null;
  loading: boolean;
  error: string | null;
  onImported: () => void;
}

export function CsvImportDialog({
  open,
  onOpenChange,
  fileName,
  plan,
  loading,
  error,
  onImported,
}: CsvImportDialogProps) {
  const [skipDuplicates, setSkipDuplicates] = useState(true);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setSkipDuplicates(true);
      setBusy(false);
    }
  }, [open]);

  const duplicatesInsideFile = useMemo(
    () => (plan ? plan.duplicates.filter((duplicate) => !duplicate.matchesExisting).length : 0),
    [plan],
  );
  const duplicatesExisting = useMemo(
    () => (plan ? plan.duplicates.filter((duplicate) => duplicate.matchesExisting).length : 0),
    [plan],
  );

  const toImport = plan ? (skipDuplicates ? plan.unique.length : plan.parsed.length) : 0;

  const handleConfirm = async () => {
    if (!plan) return;
    setBusy(true);
    try {
      const result = await applyCsvImportPlan(plan, { includeDuplicates: !skipDuplicates });
      const bits = [`Imported ${result.transactions} transaction(s)`];
      if (result.categories > 0) bits.push(`created ${result.categories} category(ies)`);
      if (result.duplicatesSkipped > 0) bits.push(`skipped ${result.duplicatesSkipped} duplicate(s)`);
      toast.success(`${bits.join(", ")}.`);
      onImported();
      onOpenChange(false);
    } catch (importError) {
      toast.error(
        importError instanceof Error ? importError.message : "CSV import failed. No rows were written.",
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Import transactions from CSV</DialogTitle>
          <DialogDescription className="break-all">
            {fileName || "Spreadsheet"} — nothing is written until you confirm.
          </DialogDescription>
        </DialogHeader>

        <DialogBody className="space-y-4">
          {loading ? <p className="text-sm text-muted-foreground">Reading spreadsheet…</p> : null}

          {error ? (
            <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-4">
              <div className="flex items-start gap-2 text-destructive">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" />
                <div className="space-y-1">
                  <p className="text-sm font-medium">This CSV could not be imported.</p>
                  <p className="text-sm">{error}</p>
                </div>
              </div>
            </div>
          ) : null}

          {plan ? (
            <>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <Badge variant="success">{plan.unique.length} ready</Badge>
                {plan.duplicates.length > 0 ? (
                  <Badge variant="warning">{plan.duplicates.length} duplicate(s)</Badge>
                ) : null}
                {plan.errors.length > 0 ? (
                  <Badge variant="destructive">{plan.errors.length} row(s) with errors</Badge>
                ) : null}
                {plan.newCategories.length > 0 ? (
                  <Badge variant="info">{plan.newCategories.length} new category(ies)</Badge>
                ) : null}
                <span className="text-muted-foreground">
                  {plan.totalRows} row(s) in file
                </span>
              </div>

              {plan.duplicates.length > 0 ? (
                <div className="space-y-2 rounded-lg border border-border p-4">
                  <label className="flex items-start gap-2 text-sm">
                    <Checkbox
                      checked={skipDuplicates}
                      onCheckedChange={(checked) => setSkipDuplicates(checked === true)}
                      aria-label="Skip duplicate rows"
                      className="mt-0.5"
                    />
                    <span>
                      Skip {plan.duplicates.length} likely duplicate(s)
                      <span className="mt-0.5 block text-xs text-muted-foreground">
                        {duplicatesExisting} already in your records, {duplicatesInsideFile} repeated
                        within this file. Uncheck to import them anyway.
                      </span>
                    </span>
                  </label>
                </div>
              ) : null}

              {plan.newCategories.length > 0 ? (
                <div className="space-y-2">
                  <p className="flex items-center gap-2 text-sm font-medium">
                    <PlusCircle className="size-4 text-primary" />
                    Categories that will be created
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {plan.newCategories.map((category) => (
                      <Badge key={category.id} variant="outline">
                        {category.name} · {category.type}
                      </Badge>
                    ))}
                  </div>
                </div>
              ) : null}

              {plan.errors.length > 0 ? (
                <div className="space-y-2">
                  <p className="flex items-center gap-2 text-sm font-medium text-destructive">
                    <AlertTriangle className="size-4" />
                    Rows that will be skipped
                  </p>
                  <div className="max-h-48 overflow-y-auto rounded-lg border border-destructive/30 bg-destructive/5">
                    <ul className="divide-y divide-destructive/15 text-sm">
                      {plan.errors.map((rowError) => (
                        <li key={`${rowError.row}-${rowError.errors.join("|")}`} className="px-3 py-2">
                          <span className="font-medium">Row {rowError.row}:</span>{" "}
                          <span className="text-muted-foreground">{rowError.errors.join(" ")}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Fix these rows in the spreadsheet and import the file again — nothing is lost.
                  </p>
                </div>
              ) : null}

              {plan.parsed.length === 0 ? (
                <div className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm text-warning-foreground dark:text-warning">
                  <FileSpreadsheet className="mt-0.5 size-4 shrink-0" />
                  No readable transactions. Check that the file has date, description and amount columns.
                </div>
              ) : null}
            </>
          ) : null}
        </DialogBody>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            Cancel
          </Button>
          <Button type="button" onClick={handleConfirm} disabled={!plan || busy || toImport === 0}>
            {busy ? "Importing…" : `Import ${toImport} transaction(s)`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
