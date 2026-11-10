import { useEffect, useState } from "react";
import { toast } from "sonner";
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  ExternalLink,
  FileSpreadsheet,
  Loader2,
  Plus,
  ShieldCheck,
} from "lucide-react";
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
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  ALL_SHEET_TITLES,
  DEFAULT_SPREADSHEET_TITLE,
  isGoogleConfigured,
  spreadsheetUrl,
} from "@/google/config";
import { friendlyGoogleError } from "@/google/errors";
import {
  completeMigration,
  createSpreadsheet,
  inspectSpreadsheet,
  preloadGoogle,
  previewMigration,
  signIn,
  type MigrationResult,
} from "@/google/service";
import { useSyncStore } from "@/state/sync";
import { exportAll, serializeBackup } from "@/data/backup";
import { downloadText } from "@/lib/download";
import { formatDateTime, todayISO } from "@/lib/date";
import { cn } from "@/lib/utils";
import type {
  DriveSpreadsheet,
  GoogleAccount,
  MigrationPreview,
  SpreadsheetRef,
  SyncStrategy,
} from "@/google/types";

type Step = "account" | "choose" | "preview";
type Busy = "signin" | "refresh" | "create" | "inspect" | "preview" | "connect" | "backup" | null;

const STRATEGIES: {
  value: SyncStrategy;
  title: string;
  description: string;
  destructive: boolean;
}[] = [
  {
    value: "merge",
    title: "Merge both (recommended)",
    description:
      "Keep records from both sides. The newest edit wins; deletions made on either side are respected.",
    destructive: false,
  },
  {
    value: "push-local",
    title: "Replace the spreadsheet with this device",
    description:
      "Write this device's records into the spreadsheet. budgIT tabs are replaced; unrelated tabs and extra columns are left alone.",
    destructive: true,
  },
  {
    value: "pull-remote",
    title: "Replace this device with the spreadsheet",
    description:
      "Overwrite this device's records with the spreadsheet's records. Your current local data is replaced.",
    destructive: true,
  },
];

const BUDGIT_TITLES = new Set<string>(ALL_SHEET_TITLES);

function totalRecords(counts: Partial<Record<string, number>> | undefined): number {
  return Object.values(counts ?? {}).reduce<number>((sum, value) => sum + (value ?? 0), 0);
}

function looksLikeBudgit(sheets: { title: string }[] | undefined): boolean {
  if (!sheets || sheets.length === 0) return false;
  return sheets.some((sheet) => BUDGIT_TITLES.has(sheet.title));
}

function resultMessage(result: MigrationResult): string {
  const { pulled, pushed, conflicts, warnings } = result.result;
  const parts = [`Pulled ${pulled}`, `pushed ${pushed}`];
  if (conflicts.length > 0) parts.push(`${conflicts.length} conflict(s) resolved`);
  if (warnings.length > 0) parts.push(`${warnings.length} warning(s)`);
  return `Connected to Google Sheets. ${parts.join(" · ")}.`;
}

/**
 * Sign-in → choose/create spreadsheet → preview → connect.
 *
 * The preview is read-only and shows exact counts before anything is written.
 * Destructive strategies require an explicit checkbox confirmation.
 */
export function GoogleSheetsConnectDialog({
  open,
  onOpenChange,
  onConnected,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConnected?: (result: MigrationResult) => void;
}) {
  const configured = isGoogleConfigured();
  const gisReady = useSyncStore((state) => state.gisReady);

  const [step, setStep] = useState<Step>("account");
  const [account, setAccount] = useState<GoogleAccount | null>(null);
  const [spreadsheets, setSpreadsheets] = useState<DriveSpreadsheet[]>([]);
  const [listError, setListError] = useState<string | null>(null);
  const [selected, setSelected] = useState<SpreadsheetRef | null>(null);
  const [newTitle, setNewTitle] = useState(DEFAULT_SPREADSHEET_TITLE);
  const [pasteValue, setPasteValue] = useState("");
  const [strategy, setStrategy] = useState<SyncStrategy>("merge");
  const [preview, setPreview] = useState<MigrationPreview | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState<Busy>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    if (configured) preloadGoogle();

    setStep("account");
    setAccount(null);
    setSpreadsheets([]);
    setListError(null);
    setSelected(null);
    setNewTitle(DEFAULT_SPREADSHEET_TITLE);
    setPasteValue("");
    setStrategy("merge");
    setPreview(null);
    setConfirmed(false);
    setBusy(null);
    setError(null);
  }, [open, configured]);

  const resetPreview = () => {
    setPreview(null);
    setConfirmed(false);
  };

  const handleSignIn = async () => {
    setError(null);
    setBusy("signin");
    try {
      // No await before this call: the Google popup needs the click gesture.
      const result = await signIn();
      setAccount(result.account);
      setSpreadsheets(result.spreadsheets);
      setListError(result.listError);
      setStep("choose");
    } catch (signInError) {
      setError(friendlyGoogleError(signInError));
    } finally {
      setBusy(null);
    }
  };

  const handleRefresh = async () => {
    setError(null);
    setBusy("refresh");
    try {
      const result = await signIn();
      setAccount(result.account);
      setSpreadsheets(result.spreadsheets);
      setListError(result.listError);
    } catch (refreshError) {
      setError(friendlyGoogleError(refreshError));
    } finally {
      setBusy(null);
    }
  };

  const handleCreate = async () => {
    if (!account) return;
    setError(null);
    resetPreview();
    setBusy("create");
    try {
      const ref = await createSpreadsheet(newTitle);
      setSelected(ref);
      await loadPreview(ref.id, ref.name, strategy);
    } catch (createError) {
      setError(friendlyGoogleError(createError));
      setBusy(null);
    }
  };

  const handleInspect = async () => {
    if (!account) return;
    setError(null);
    resetPreview();
    setBusy("inspect");
    try {
      const info = await inspectSpreadsheet(pasteValue);
      setSelected({ id: info.id, name: info.name, url: info.url });
      await loadPreview(info.id, info.name, strategy);
    } catch (inspectError) {
      setError(friendlyGoogleError(inspectError));
      setBusy(null);
    }
  };

  const loadPreview = async (id: string, name: string, nextStrategy: SyncStrategy) => {
    setBusy("preview");
    setError(null);
    setPreview(null);
    setConfirmed(false);
    try {
      const result = await previewMigration(id, nextStrategy);
      setPreview(result);
      setSelected({
        id: result.spreadsheet.id,
        name: result.spreadsheet.name || name,
        url: result.spreadsheet.url,
      });
      setStep("preview");
    } catch (previewError) {
      setError(friendlyGoogleError(previewError));
    } finally {
      setBusy(null);
    }
  };

  const handleSelect = (spreadsheet: DriveSpreadsheet) => {
    setSelected({
      id: spreadsheet.id,
      name: spreadsheet.name,
      url: spreadsheet.webViewLink || spreadsheetUrl(spreadsheet.id),
    });
    resetPreview();
    setError(null);
  };

  const handleStrategyChange = (next: SyncStrategy) => {
    if (next === strategy) return;
    setStrategy(next);
    setConfirmed(false);
    if (selected) void loadPreview(selected.id, selected.name, next);
  };

  const handleBack = () => {
    setError(null);
    if (step === "preview") {
      setPreview(null);
      setConfirmed(false);
      setStep("choose");
      return;
    }
    setStep("account");
  };

  const handleBackup = async () => {
    setBusy("backup");
    try {
      const payload = await exportAll();
      downloadText(
        serializeBackup(payload),
        `budgit-backup-${todayISO()}.json`,
        "application/json;charset=utf-8",
      );
      toast.success("Backup downloaded.");
    } catch {
      toast.error("Could not create a backup. Nothing was changed.");
    } finally {
      setBusy(null);
    }
  };

  const handleConnect = async () => {
    if (!account || !selected || !preview) return;
    if (strategy !== "merge" && !confirmed) {
      setError("Tick the confirmation box to continue with a replacement strategy.");
      return;
    }

    setError(null);
    setBusy("connect");
    try {
      const result = await completeMigration({
        spreadsheetId: selected.id,
        spreadsheetName: selected.name,
        account,
        strategy,
      });
      toast.success(resultMessage(result));
      onConnected?.(result);
      onOpenChange(false);
    } catch (connectError) {
      setError(friendlyGoogleError(connectError));
    } finally {
      setBusy(null);
    }
  };

  const title =
    step === "account"
      ? "Connect Google Sheets"
      : step === "choose"
        ? "Choose a spreadsheet"
        : "Preview migration";

  const description =
    step === "account"
      ? "Sign in with the Google account that should own the spreadsheet. budgIT only requests access to spreadsheets it creates."
      : step === "choose"
        ? "Pick a spreadsheet this app already created, or create a new one."
        : "Review exactly what will change before anything is written.";

  const strategyMeta = STRATEGIES.find((item) => item.value === strategy) ?? STRATEGIES[0];
  const previewCounts = preview?.preview;
  const localTotal = totalRecords(previewCounts?.local);
  const remoteTotal = totalRecords(previewCounts?.remote);
  const mergedTotal = totalRecords(previewCounts?.merged);
  const hasBudgitSetup = looksLikeBudgit(preview?.spreadsheet.sheets);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>

        <DialogBody className="space-y-4">
          {!configured ? (
            <div className="rounded-lg border border-warning/40 bg-warning/10 p-4 text-sm">
              <div className="flex items-start gap-2">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" />
                <p>
                  Google sign-in is not configured for this build. Add{" "}
                  <code className="rounded bg-muted px-1 py-0.5">VITE_GOOGLE_CLIENT_ID</code> and
                  restart the app.
                </p>
              </div>
            </div>
          ) : null}

          {error ? (
            <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
              <div className="flex items-start gap-2">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" />
                <div className="space-y-1.5">
                  <p>{error}</p>
                  {step !== "account" ? (
                    <Button
                      variant="link"
                      size="sm"
                      className="h-auto p-0 text-destructive"
                      onClick={() => {
                        setError(null);
                        setStep("account");
                      }}
                    >
                      Sign in again
                    </Button>
                  ) : null}
                </div>
              </div>
            </div>
          ) : null}

          {step === "preview" && !preview && busy === "preview" ? (
            <div className="flex items-center gap-2 rounded-lg border border-border bg-muted/30 p-4 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
              Building the migration preview…
            </div>
          ) : null}

          {/* ------------------------------ account ------------------------------ */}
          {step === "account" && configured ? (
            <div className="space-y-4">
              <div className="rounded-lg border border-border bg-muted/30 p-4">
                <div className="flex items-start gap-3">
                  <ShieldCheck className="mt-0.5 size-5 shrink-0 text-primary" />
                  <div className="space-y-1 text-sm">
                    <p className="font-medium">Private by design</p>
                    <p className="text-muted-foreground">
                      budgIT uses Google&apos;s browser token flow. There is no backend, no client
                      secret, and no access token is stored. Only spreadsheets created by this app
                      are visible to it.
                    </p>
                  </div>
                </div>
              </div>

              <Button
                className="w-full sm:w-auto"
                disabled={!gisReady || busy !== null}
                onClick={() => void handleSignIn()}
              >
                {busy === "signin" ? <Loader2 className="animate-spin" /> : <FileSpreadsheet />}
                {busy === "signin" ? "Signing in…" : "Sign in with Google"}
              </Button>

              {!gisReady ? (
                <p className="text-xs text-muted-foreground">
                  Loading Google sign-in. This only needs to happen once per page load.
                </p>
              ) : null}
            </div>
          ) : null}

          {/* ------------------------------- choose ------------------------------ */}
          {step === "choose" && configured ? (
            <div className="space-y-5">
              {account ? (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2 text-sm">
                  <div className="min-w-0">
                    <p className="truncate font-medium">{account.name}</p>
                    <p className="truncate text-xs text-muted-foreground">{account.email}</p>
                  </div>
                  <Button variant="ghost" size="sm" onClick={() => void handleRefresh()} disabled={busy !== null}>
                    {busy === "refresh" ? <Loader2 className="animate-spin" /> : null}
                    Refresh list
                  </Button>
                </div>
              ) : null}

              <div className="space-y-2">
                <p className="text-sm font-medium">Spreadsheets created by budgIT</p>
                {listError ? (
                  <div className="rounded-lg border border-warning/40 bg-warning/10 p-3 text-xs">
                    Could not list Drive files: {listError} You can still paste a spreadsheet link
                    below.
                  </div>
                ) : null}
                {spreadsheets.length === 0 ? (
                  <p className="rounded-lg border border-dashed border-border p-3 text-xs text-muted-foreground">
                    No budgIT spreadsheets found yet. Create one below.
                  </p>
                ) : (
                  <ul className="max-h-48 space-y-1 overflow-y-auto">
                    {spreadsheets.map((spreadsheet) => {
                      const active = selected?.id === spreadsheet.id;
                      return (
                        <li key={spreadsheet.id}>
                          <button
                            type="button"
                            onClick={() => handleSelect(spreadsheet)}
                            aria-pressed={active}
                            className={cn(
                              "flex w-full items-center justify-between gap-3 rounded-lg border px-3 py-2 text-left text-sm transition-colors",
                              active
                                ? "border-primary bg-primary/10"
                                : "border-border hover:bg-accent",
                            )}
                          >
                            <span className="min-w-0">
                              <span className="block truncate font-medium">{spreadsheet.name}</span>
                              {spreadsheet.modifiedTime ? (
                                <span className="block text-xs text-muted-foreground">
                                  Modified {formatDateTime(spreadsheet.modifiedTime)}
                                </span>
                              ) : null}
                            </span>
                            {active ? <Check className="size-4 shrink-0 text-primary" /> : null}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>

              <div className="space-y-2">
                <Label htmlFor="google-new-title">Create a new spreadsheet</Label>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <Input
                    id="google-new-title"
                    value={newTitle}
                    onChange={(event) => setNewTitle(event.target.value)}
                    placeholder={DEFAULT_SPREADSHEET_TITLE}
                    disabled={busy !== null}
                  />
                  <Button
                    variant="outline"
                    onClick={() => void handleCreate()}
                    disabled={busy !== null || !newTitle.trim()}
                    className="shrink-0"
                  >
                    {busy === "create" ? <Loader2 className="animate-spin" /> : <Plus />}
                    Create
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground">
                  A spreadsheet with the budgIT tabs, headers and README is created in your Drive.
                </p>
              </div>

              <div className="space-y-2">
                <Label htmlFor="google-paste">Use an existing budgIT spreadsheet</Label>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <Input
                    id="google-paste"
                    value={pasteValue}
                    onChange={(event) => setPasteValue(event.target.value)}
                    placeholder="Paste a Google Sheets link or ID"
                    disabled={busy !== null}
                  />
                  <Button
                    variant="outline"
                    onClick={() => void handleInspect()}
                    disabled={busy !== null || !pasteValue.trim()}
                    className="shrink-0"
                  >
                    {busy === "inspect" ? <Loader2 className="animate-spin" /> : null}
                    Use sheet
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground">
                  Google only lets budgIT open spreadsheets it created. If access is refused, create
                  a new spreadsheet above instead.
                </p>
              </div>

              {selected ? (
                <div className="rounded-lg border border-primary/30 bg-primary/5 p-3 text-sm">
                  <p className="font-medium">{selected.name}</p>
                  <p className="text-xs text-muted-foreground">
                    Selected. Review the migration preview before connecting.
                  </p>
                </div>
              ) : null}
            </div>
          ) : null}

          {/* ------------------------------ preview ------------------------------ */}
          {step === "preview" && preview ? (
            <div className="space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-2 rounded-lg border border-border bg-muted/30 p-3">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">{preview.spreadsheet.name}</p>
                  <p className="text-xs text-muted-foreground">
                    {preview.spreadsheet.sheets.length} tab(s) ·{" "}
                    {preview.remoteInitialized ? "budgIT schema found" : "new budgIT setup"}
                  </p>
                </div>
                <Button variant="outline" size="sm" asChild>
                  <a href={preview.spreadsheet.url} target="_blank" rel="noreferrer">
                    <ExternalLink />
                    Open sheet
                  </a>
                </Button>
              </div>

              {!hasBudgitSetup && !preview.remoteInitialized ? (
                <p className="rounded-lg border border-border bg-muted/30 p-3 text-xs text-muted-foreground">
                  This spreadsheet does not have budgIT tabs yet. The required tabs and headers will
                  be added; existing unrelated tabs are left untouched.
                </p>
              ) : null}

              <div className="grid grid-cols-3 gap-2">
                <div className="rounded-lg border border-border px-3 py-2">
                  <p className="text-xs text-muted-foreground">This device</p>
                  <p className="text-lg font-semibold tabular-nums">{localTotal}</p>
                </div>
                <div className="rounded-lg border border-border px-3 py-2">
                  <p className="text-xs text-muted-foreground">Spreadsheet</p>
                  <p className="text-lg font-semibold tabular-nums">{remoteTotal}</p>
                </div>
                <div className="rounded-lg border border-border px-3 py-2">
                  <p className="text-xs text-muted-foreground">After sync</p>
                  <p className="text-lg font-semibold tabular-nums">{mergedTotal}</p>
                </div>
              </div>

              <p className="text-sm text-muted-foreground">
                {strategy === "merge" ? (
                  <>
                    {previewCounts?.localOnly ?? 0} record(s) exist only here ·{" "}
                    {previewCounts?.remoteOnly ?? 0} only in the spreadsheet ·{" "}
                    {previewCounts?.localWins ?? 0} newer here ·{" "}
                    {previewCounts?.remoteWins ?? 0} newer in the spreadsheet.
                    {(previewCounts?.localDeletions ?? 0) + (previewCounts?.remoteDeletions ?? 0) > 0
                      ? ` ${(previewCounts?.localDeletions ?? 0) + (previewCounts?.remoteDeletions ?? 0)} deletion(s) will also be applied.`
                      : ""}
                  </>
                ) : strategy === "push-local" ? (
                  <>
                    The spreadsheet&apos;s budgIT records will be replaced with this device&apos;s{" "}
                    {localTotal} record(s).
                  </>
                ) : (
                  <>
                    This device&apos;s records will be replaced with the spreadsheet&apos;s{" "}
                    {remoteTotal} record(s).
                  </>
                )}
              </p>

              {previewCounts?.remoteIsEmpty ? (
                <p className="rounded-lg border border-success/30 bg-success/10 p-3 text-xs">
                  The spreadsheet is empty. Nothing in the cloud will be overwritten.
                </p>
              ) : null}

              {(previewCounts?.warnings.length ?? 0) > 0 ? (
                <details className="rounded-lg border border-warning/40 bg-warning/10 p-3 text-xs">
                  <summary className="cursor-pointer font-medium">
                    {previewCounts?.warnings.length} warning(s) from the spreadsheet
                  </summary>
                  <ul className="mt-2 list-disc space-y-1 pl-4">
                    {previewCounts?.warnings.slice(0, 8).map((warning, index) => (
                      <li key={`${index}-${warning}`}>{warning}</li>
                    ))}
                  </ul>
                </details>
              ) : null}

              {(previewCounts?.conflicts.length ?? 0) > 0 ? (
                <details className="rounded-lg border border-border bg-background p-3 text-xs">
                  <summary className="cursor-pointer font-medium">
                    {previewCounts?.conflicts.length} conflict(s) will be resolved automatically
                  </summary>
                  <ul className="mt-2 list-disc space-y-1 pl-4">
                    {previewCounts?.conflicts.slice(0, 8).map((conflict) => (
                      <li key={`${conflict.table}:${conflict.id}`}>
                        {conflict.label} ({conflict.table}) —{" "}
                        {conflict.resolution === "remote"
                          ? "newer spreadsheet copy wins"
                          : "newer device copy wins"}
                      </li>
                    ))}
                  </ul>
                </details>
              ) : null}

              <fieldset className="space-y-2">
                <legend className="text-sm font-medium">Migration strategy</legend>
                <div role="radiogroup" aria-label="Migration strategy" className="space-y-2">
                  {STRATEGIES.map((option) => (
                    <button
                      key={option.value}
                      type="button"
                      role="radio"
                      aria-checked={strategy === option.value}
                      disabled={busy !== null}
                      onClick={() => handleStrategyChange(option.value)}
                      className={cn(
                        "flex w-full items-start gap-3 rounded-lg border p-3 text-left text-sm transition-colors",
                        strategy === option.value
                          ? "border-primary bg-primary/10"
                          : "border-border hover:bg-accent",
                        option.destructive && "hover:border-destructive/40",
                      )}
                    >
                      <span
                        className={cn(
                          "mt-0.5 grid size-4 shrink-0 place-items-center rounded-full border",
                          strategy === option.value ? "border-primary" : "border-muted-foreground/40",
                        )}
                      >
                        {strategy === option.value ? (
                          <span className="size-2 rounded-full bg-primary" />
                        ) : null}
                      </span>
                      <span>
                        <span className="block font-medium">{option.title}</span>
                        <span className="mt-0.5 block text-xs text-muted-foreground">
                          {option.description}
                        </span>
                      </span>
                    </button>
                  ))}
                </div>
              </fieldset>

              {strategyMeta.destructive ? (
                <div className="space-y-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm">
                  <p className="flex items-center gap-2 font-medium text-destructive">
                    <AlertTriangle className="size-4" />
                    This replaces existing data
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {strategy === "push-local"
                      ? "The spreadsheet's budgIT records will be replaced. Other tabs and extra columns are not touched."
                      : "This device's records will be replaced. Download a backup first if you may need the current data."}
                  </p>
                  <label className="flex items-start gap-2 text-xs">
                    <Checkbox
                      checked={confirmed}
                      onCheckedChange={(value) => setConfirmed(value === true)}
                      disabled={busy !== null}
                    />
                    <span>
                      I understand this replacement and have a backup if I need one.
                    </span>
                  </label>
                  <Button variant="outline" size="sm" onClick={() => void handleBackup()} disabled={busy !== null}>
                    {busy === "backup" ? <Loader2 className="animate-spin" /> : null}
                    Download JSON backup
                  </Button>
                </div>
              ) : null}

            </div>
          ) : null}
        </DialogBody>

        <DialogFooter className="sm:justify-between">
          <div className="flex items-center gap-2">
            {step !== "account" ? (
              <Button variant="ghost" onClick={handleBack} disabled={busy !== null}>
                <ArrowLeft />
                Back
              </Button>
            ) : null}
            <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={busy === "connect"}>
              Cancel
            </Button>
          </div>

          <div className="flex items-center gap-2">
            {step === "choose" ? (
              <Button
                onClick={() => {
                  if (selected) void loadPreview(selected.id, selected.name, strategy);
                }}
                disabled={!selected || busy !== null}
              >
                {busy === "preview" ? <Loader2 className="animate-spin" /> : null}
                Preview migration
              </Button>
            ) : null}

            {step === "preview" ? (
              <Button
                onClick={() => void handleConnect()}
                disabled={
                  busy !== null ||
                  !preview ||
                  (strategy !== "merge" && !confirmed)
                }
              >
                {busy === "connect" ? <Loader2 className="animate-spin" /> : null}
                {strategy === "merge"
                  ? "Connect & sync"
                  : strategy === "push-local"
                    ? "Replace sheet & connect"
                    : "Replace device & connect"}
              </Button>
            ) : null}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
