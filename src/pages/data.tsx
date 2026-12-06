import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useLiveQuery } from "dexie-react-hooks";
import { toast } from "sonner";
import {
  AlertTriangle,
  ArrowDownToLine,
  ArrowUpFromLine,
  Cloud,
  CloudOff,
  Database,
  FileSpreadsheet,
  HardDrive,
  Lock,
  Sparkles,
  Trash2,
} from "lucide-react";
import { PageHeader } from "@/components/layout/page-header";
import { CsvImportDialog } from "@/components/data/csv-import-dialog";
import { GoogleSheetsCard } from "@/components/data/google-sheets-card";
import { JsonRestoreDialog } from "@/components/data/json-restore-dialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { ConfirmDialog } from "@/components/ui/dialog";
import { TABLES } from "@/data/db";
import { serializeBackup } from "@/data/backup";
import { buildCsvImportPlan, type CsvImportPlan } from "@/data/csv-import";
import { transactionsToCsv } from "@/data/csv";
import { hasDemoData, installDemoData, removeDemoData } from "@/data/demo";
import { ensureSeeded } from "@/data/repositories";
import { getStorageAdapter } from "@/data/storage";
import { TABLE_LABELS } from "@/data/table-meta";
import { resetAfterErase } from "@/google/service";
import { useCategories, usePaymentMethods, useSettings, useTransactions } from "@/state/hooks";
import { formatDateTime, todayISO } from "@/lib/date";
import { downloadText } from "@/lib/download";
import { LAST_BACKUP_KEY, clearPrefs, readPref, writePref } from "@/lib/prefs";

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / 1024 ** index;
  return `${value.toFixed(index === 0 ? 0 : 1)} ${units[index]}`;
}

export function DataPage() {
  const settings = useSettings();
  const cloudMode = settings.storageMode === "google-sheets";
  const adapter = getStorageAdapter(settings.storageMode);
  const transactions = useTransactions();
  const categories = useCategories(true);
  const paymentMethods = usePaymentMethods();

  const counts = useLiveQuery(() => adapter.counts(), [adapter], undefined);
  const totalRecords = counts
    ? Object.values(counts).reduce((sum, value) => sum + (value ?? 0), 0)
    : 0;

  const [hasDemo, setHasDemo] = useState(false);
  const [loadingDemo, setLoadingDemo] = useState(false);
  const [wipeConfirmOpen, setWipeConfirmOpen] = useState(false);
  const [storage, setStorage] = useState<{ usage: number; quota: number } | null>(null);
  const [lastBackupAt, setLastBackupAt] = useState<string | null>(() => readPref(LAST_BACKUP_KEY));

  const [restoreFile, setRestoreFile] = useState<{ name: string; content: string } | null>(null);
  const [restoreOpen, setRestoreOpen] = useState(false);

  const [csvFileName, setCsvFileName] = useState("");
  const [csvPlan, setCsvPlan] = useState<CsvImportPlan | null>(null);
  const [csvLoading, setCsvLoading] = useState(false);
  const [csvError, setCsvError] = useState<string | null>(null);
  const [csvDialogOpen, setCsvDialogOpen] = useState(false);

  const jsonInputRef = useRef<HTMLInputElement>(null);
  const csvInputRef = useRef<HTMLInputElement>(null);

  const checkDemoStatus = async () => {
    try {
      setHasDemo(await hasDemoData());
    } catch {
      setHasDemo(false);
    }
  };

  useEffect(() => {
    void checkDemoStatus();
  }, [transactions]);

  useEffect(() => {
    if (typeof navigator === "undefined" || !navigator.storage?.estimate) return;
    let cancelled = false;
    navigator.storage
      .estimate()
      .then((estimate) => {
        if (!cancelled) {
          setStorage({ usage: estimate.usage ?? 0, quota: estimate.quota ?? 0 });
        }
      })
      .catch(() => {
        // Storage estimates are best-effort; the page works without them.
      });
    return () => {
      cancelled = true;
    };
  }, [counts]);

  /* ---------------------------------------------------------------------- */
  /* Backup & export                                                         */
  /* ---------------------------------------------------------------------- */

  const recordBackup = () => {
    const at = new Date().toISOString();
    writePref(LAST_BACKUP_KEY, at);
    setLastBackupAt(at);
  };

  const handleExportJson = async () => {
    try {
      const payload = await adapter.exportAll();
      downloadText(
        serializeBackup(payload),
        `budgit-backup-${todayISO()}.json`,
        "application/json;charset=utf-8",
      );
      recordBackup();
      toast.success("Complete JSON backup downloaded.");
    } catch {
      toast.error("Could not export your data. Nothing was changed.");
    }
  };

  const handleJsonFileSelected = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (jsonInputRef.current) jsonInputRef.current.value = "";
    if (!file) return;

    try {
      const content = await file.text();
      setRestoreFile({ name: file.name, content });
      setRestoreOpen(true);
    } catch {
      toast.error("Could not read that file.");
    }
  };

  const handleExportCsv = () => {
    try {
      downloadText(
        transactionsToCsv(transactions, categories, paymentMethods),
        `budgit-transactions-${todayISO()}.csv`,
        "text/csv;charset=utf-8",
      );
      toast.success(
        transactions.length > 0
          ? "Transactions exported as CSV."
          : "Exported an empty CSV with the right column headers.",
      );
    } catch {
      toast.error("Could not export transactions.");
    }
  };

  const handleCsvFileSelected = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (csvInputRef.current) csvInputRef.current.value = "";
    if (!file) return;

    setCsvFileName(file.name);
    setCsvPlan(null);
    setCsvError(null);
    setCsvLoading(true);
    setCsvDialogOpen(true);

    try {
      const text = await file.text();
      setCsvPlan(await buildCsvImportPlan(text));
    } catch (error) {
      setCsvError(error instanceof Error ? error.message : "That file could not be read.");
    } finally {
      setCsvLoading(false);
    }
  };

  /* ---------------------------------------------------------------------- */
  /* Demo data & erase                                                       */
  /* ---------------------------------------------------------------------- */

  const handleLoadDemo = async () => {
    setLoadingDemo(true);
    try {
      await installDemoData();
      await checkDemoStatus();
      toast.success("Sample demo transactions, budgets and goals loaded. They are marked as demo.");
    } catch {
      toast.error("Could not load demo data.");
    } finally {
      setLoadingDemo(false);
    }
  };

  const handleRemoveDemo = async () => {
    setLoadingDemo(true);
    try {
      await removeDemoData();
      await checkDemoStatus();
      toast.success("Demo records removed cleanly.");
    } catch {
      toast.error("Could not remove demo data.");
    } finally {
      setLoadingDemo(false);
    }
  };

  const handleWipeAll = async () => {
    try {
      await adapter.clearAll();
      await ensureSeeded();
      clearPrefs();
      resetAfterErase();
      setLastBackupAt(null);
      setWipeConfirmOpen(false);
      await checkDemoStatus();
      toast.success(
        cloudMode
          ? "All data erased from this device and the connected spreadsheet. Google Sheets disconnected."
          : "All local data erased. Default settings and categories restored.",
      );
    } catch {
      toast.error(
        cloudMode
          ? "Could not finish erasing everything. Your local data is intact — reconnect Google Sheets and try again."
          : "Could not erase local data.",
      );
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Data & Storage"
        description="Local-first by default. Back up regularly, connect Google Sheets if you want a cloud mirror, and restore only files you trust."
      />

      {/* Storage mode ------------------------------------------------------ */}
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <HardDrive className="size-5 text-primary" />
              <CardTitle>{cloudMode ? "Google Sheets + local cache" : "Local-first storage"}</CardTitle>
            </div>
            {cloudMode ? <Badge variant="info">Cloud mirror</Badge> : <Badge variant="success">Active</Badge>}
          </div>
          <CardDescription>
            {cloudMode
              ? "Records are cached in IndexedDB on this device and mirrored to a spreadsheet you own. Local reads stay fast and offline-capable."
              : "Income, expenses, budgets, goals and preferences are stored in IndexedDB on this device. Nothing is uploaded to a server."}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {TABLES.map((table) => (
              <div key={table} className="rounded-lg border border-border bg-muted/30 px-3 py-2">
                <p className="text-xs text-muted-foreground">{TABLE_LABELS[table]}</p>
                <p className="text-lg font-semibold tabular-nums">{counts?.[table] ?? 0}</p>
              </div>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
            <span>{totalRecords} stored record(s)</span>
            {storage && storage.quota > 0 ? (
              <>
                <span aria-hidden="true">·</span>
                <span>
                  Using {formatBytes(storage.usage)} of about {formatBytes(storage.quota)} available
                  to this browser
                </span>
              </>
            ) : null}
          </div>

          <div className="grid gap-3 lg:grid-cols-2">
            <div className="rounded-lg border border-border bg-muted/30 p-4">
              <div className="flex items-start gap-3">
                <Lock className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
                <div className="space-y-1 text-sm">
                  <p className="font-medium text-foreground">Private, but not encrypted</p>
                  <p className="text-muted-foreground">
                    The browser does not encrypt IndexedDB for you. Anyone who can use this browser
                    profile can read the data. Keep backups somewhere safe.
                  </p>
                </div>
              </div>
            </div>
            <div className="rounded-lg border border-border bg-muted/30 p-4">
              <div className="flex items-start gap-3">
                {cloudMode ? (
                  <Cloud className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
                ) : (
                  <CloudOff className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
                )}
                <div className="space-y-1 text-sm">
                  <p className="font-medium text-foreground">
                    {cloudMode ? "Cloud mirror, local cache" : "Optional Google Sheets sync"}
                  </p>
                  <p className="text-muted-foreground">
                    {cloudMode
                      ? "The spreadsheet is the cloud copy. Access tokens stay in memory, and only the spreadsheet name and account email are saved on this device."
                      : "Connect a spreadsheet you own from the card below. Local data remains the fast cache, so the app keeps working offline."}
                  </p>
                </div>
              </div>
            </div>
          </div>
        </CardContent>
      </Card>

      <GoogleSheetsCard />

      {/* Backup & restore -------------------------------------------------- */}
      <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
        <Card>
          <CardHeader>
            <div className="flex items-center gap-2">
              <Database className="size-5 text-primary" />
              <CardTitle>JSON backup & restore</CardTitle>
            </div>
            <CardDescription>
              One portable file with settings, transactions, categories, payment methods, budgets,
              goals and recurring rules.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <Button className="w-full" size="sm" onClick={handleExportJson}>
              <ArrowDownToLine className="size-4" />
              Download JSON backup
            </Button>
            <p className="text-xs text-muted-foreground">
              {lastBackupAt
                ? `Last backup from this browser: ${formatDateTime(lastBackupAt)}`
                : "No backup has been downloaded from this browser yet."}
            </p>

            <input
              type="file"
              ref={jsonInputRef}
              accept=".json,application/json"
              className="hidden"
              onChange={handleJsonFileSelected}
            />
            <Button
              variant="outline"
              size="sm"
              className="w-full"
              onClick={() => jsonInputRef.current?.click()}
            >
              <ArrowUpFromLine className="size-4" />
              Restore from JSON file
            </Button>
            <p className="text-xs text-muted-foreground">
              You will see exactly what is new, what already exists, and what conflicts before
              choosing to merge or replace.
            </p>
            <Button variant="ghost" size="sm" className="w-full" asChild>
              <Link to="/settings?tab=backup">
                Encrypted backups, automatic backups &amp; Excel export
              </Link>
            </Button>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <div className="flex items-center gap-2">
              <FileSpreadsheet className="size-5 text-primary" />
              <CardTitle>CSV import & export</CardTitle>
            </div>
            <CardDescription>
              Export transactions to Excel or Google Sheets, or import a bank statement.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <Button variant="outline" size="sm" className="w-full" onClick={handleExportCsv}>
              <ArrowDownToLine className="size-4" />
              Export transactions as CSV
            </Button>

            <input
              type="file"
              ref={csvInputRef}
              accept=".csv,text/csv"
              className="hidden"
              onChange={handleCsvFileSelected}
            />
            <Button
              variant="outline"
              size="sm"
              className="w-full"
              onClick={() => csvInputRef.current?.click()}
            >
              <ArrowUpFromLine className="size-4" />
              Import transactions from CSV
            </Button>
            <p className="text-xs text-muted-foreground">
              Rows are checked against your existing records and against each other to catch
              duplicates. Unreadable rows are listed with their line numbers.
            </p>
          </CardContent>
        </Card>
      </div>

      {/* Demo data --------------------------------------------------------- */}
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Sparkles className="size-5 text-primary" />
              <CardTitle>Sample demo data</CardTitle>
            </div>
            {hasDemo ? (
              <Badge variant="info">Demo data active</Badge>
            ) : (
              <Badge variant="outline">Not loaded</Badge>
            )}
          </div>
          <CardDescription>
            Populate realistic transactions, category limits and goals to explore the dashboard and
            reports. Demo records are marked and can be removed completely.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <Button
            variant={hasDemo ? "outline" : "default"}
            size="sm"
            disabled={loadingDemo}
            onClick={handleLoadDemo}
          >
            <Sparkles className="size-4" />
            {hasDemo ? "Re-seed demo data" : "Load sample demo data"}
          </Button>
          {hasDemo ? (
            <Button
              variant="outline"
              size="sm"
              disabled={loadingDemo}
              className="text-destructive hover:text-destructive"
              onClick={handleRemoveDemo}
            >
              <Trash2 className="size-4" />
              Remove demo records
            </Button>
          ) : null}
        </CardContent>
      </Card>

      {/* Danger zone ------------------------------------------------------- */}
      <Card className="border-destructive/30">
        <CardHeader>
          <div className="flex items-center gap-2 text-destructive">
            <AlertTriangle className="size-5" />
            <CardTitle>{cloudMode ? "Erase all data" : "Erase local data"}</CardTitle>
          </div>
          <CardDescription>
            {cloudMode
              ? "Permanently delete every record from this browser and the connected spreadsheet, then disconnect Google Sheets. Default categories and payment methods are restored."
              : "Permanently delete every record from this browser and start again with the default categories and payment methods."}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Button variant="destructive" size="sm" onClick={() => setWipeConfirmOpen(true)}>
            <Trash2 className="size-4" />
            {cloudMode ? "Erase all data" : "Erase all local data"}
          </Button>
        </CardContent>
      </Card>

      <ConfirmDialog
        open={wipeConfirmOpen}
        onOpenChange={setWipeConfirmOpen}
        title={cloudMode ? "Erase all data?" : "Erase all local data?"}
        description={
          cloudMode
            ? "This permanently deletes every transaction, budget, goal, custom category and preference from this browser AND the connected Google spreadsheet, then disconnects Google Sheets. Nothing is erased if the spreadsheet cannot be reached. Download a JSON backup first if you want a copy."
            : "This permanently deletes every transaction, budget, goal, custom category and preference stored in this browser. Download a JSON backup first if you want to keep a copy."
        }
        confirmLabel="Erase everything"
        destructive
        onConfirm={handleWipeAll}
      />

      <JsonRestoreDialog
        open={restoreOpen}
        onOpenChange={(open) => {
          setRestoreOpen(open);
          if (!open) setRestoreFile(null);
        }}
        fileName={restoreFile?.name ?? ""}
        content={restoreFile?.content ?? null}
        onRestored={() => {
          void checkDemoStatus();
        }}
      />

      <CsvImportDialog
        open={csvDialogOpen}
        onOpenChange={(open) => {
          setCsvDialogOpen(open);
          if (!open) {
            setCsvPlan(null);
            setCsvError(null);
          }
        }}
        fileName={csvFileName}
        plan={csvPlan}
        loading={csvLoading}
        error={csvError}
        onImported={() => {
          void checkDemoStatus();
        }}
      />
    </div>
  );
}
