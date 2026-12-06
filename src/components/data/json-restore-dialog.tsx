import { useEffect, useState } from "react";
import { toast } from "sonner";
import { AlertTriangle, Database, HardDriveDownload, Lock } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  exportAll,
  importAll,
  previewImport,
  serializeBackup,
  validateBackup,
  type BackupPayload,
  type ImportPreview,
  type ImportStrategy,
} from "@/data/backup";
import { TABLE_LABELS } from "@/data/table-meta";
import type { TableName } from "@/data/db";
import {
  decryptBackup,
  isEncryptedBackup,
  type EncryptedBackupEnvelope,
} from "@/data/backup-crypto";
import { formatDateTime, todayISO } from "@/lib/date";
import { downloadText } from "@/lib/download";
import { LAST_BACKUP_KEY, writePref } from "@/lib/prefs";

export interface JsonRestoreDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  fileName: string;
  /** Raw file contents. `null` while the file is still being read. */
  content: string | null;
  onRestored: () => void;
}

type LoadState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "encrypted"; envelope: EncryptedBackupEnvelope; error?: string }
  | { status: "decrypting"; envelope: EncryptedBackupEnvelope }
  | { status: "error"; errors: string[]; warnings: string[] }
  | { status: "ready"; payload: BackupPayload; preview: ImportPreview; warnings: string[] };

const TABLES = Object.keys(TABLE_LABELS) as TableName[];

export function JsonRestoreDialog({
  open,
  onOpenChange,
  fileName,
  content,
  onRestored,
}: JsonRestoreDialogProps) {
  const [state, setState] = useState<LoadState>({ status: "idle" });
  const [strategy, setStrategy] = useState<ImportStrategy>("merge");
  const [replaceConfirmed, setReplaceConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [password, setPassword] = useState("");

  useEffect(() => {
    if (!open) return;
    setStrategy("merge");
    setReplaceConfirmed(false);
    setPassword("");

    if (!content) {
      setState({ status: "idle" });
      return;
    }

    let cancelled = false;
    setState({ status: "loading" });

    void (async () => {
      try {
        const raw: unknown = JSON.parse(content);
        if (isEncryptedBackup(raw)) {
          if (!cancelled) setState({ status: "encrypted", envelope: raw });
          return;
        }
        const validation = validateBackup(raw);
        if (!validation.ok || !validation.payload) {
          if (!cancelled) {
            setState({
              status: "error",
              errors: validation.errors.length > 0 ? validation.errors : ["This file could not be read."],
              warnings: validation.warnings,
            });
          }
          return;
        }
        const preview = await previewImport(validation.payload);
        if (!cancelled) {
          setState({
            status: "ready",
            payload: validation.payload,
            preview,
            warnings: validation.warnings,
          });
        }
      } catch {
        if (!cancelled) {
          setState({
            status: "error",
            errors: ["That file is not valid JSON."],
            warnings: [],
          });
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [open, content]);

  const downloadCurrent = async () => {
    try {
      const payload = await exportAll();
      downloadText(
        serializeBackup(payload),
        `budgit-backup-${todayISO()}.json`,
        "application/json;charset=utf-8",
      );
      writePref(LAST_BACKUP_KEY, new Date().toISOString());
      toast.success("Current data downloaded. Keep it somewhere safe.");
    } catch {
      toast.error("Could not download the current data.");
    }
  };

  const handleDecrypt = async () => {
    if (state.status !== "encrypted") return;
    const envelope = state.envelope;
    setState({ status: "decrypting", envelope });
    try {
      const payload = await decryptBackup(envelope, password);
      const preview = await previewImport(payload);
      setState({ status: "ready", payload, preview, warnings: [] });
    } catch (error) {
      setState({
        status: "encrypted",
        envelope,
        error: error instanceof Error ? error.message : "Could not decrypt the backup.",
      });
    }
  };

  const handleConfirm = async () => {
    if (state.status !== "ready") return;
    setBusy(true);
    try {
      const result = await importAll(state.payload, strategy);
      const total = Object.values(result.imported).reduce((sum, value) => sum + (value ?? 0), 0);
      const duplicateNote =
        result.skippedDuplicates > 0
          ? ` Skipped ${result.skippedDuplicates} duplicate transaction(s).`
          : "";
      toast.success(
        strategy === "replace"
          ? `Replaced local data with ${total} record(s) from the backup.`
          : `Merged ${total} record(s) from the backup.${duplicateNote}`,
      );
      onRestored();
      onOpenChange(false);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Restore failed. No changes were written.");
    } finally {
      setBusy(false);
    }
  };

  const canConfirm =
    state.status === "ready" &&
    !busy &&
    state.preview.newRecords + state.preview.updatedRecords > 0 &&
    (strategy === "merge" || replaceConfirmed);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Restore from backup</DialogTitle>
          <DialogDescription className="break-all">
            {fileName || "Backup file"} — review what will change before anything is written.
          </DialogDescription>
        </DialogHeader>

        <DialogBody className="space-y-4">
          {state.status === "loading" ? (
            <p className="text-sm text-muted-foreground">Reading backup…</p>
          ) : null}

          {state.status === "idle" ? (
            <p className="text-sm text-muted-foreground">No file selected yet.</p>
          ) : null}

          {state.status === "encrypted" || state.status === "decrypting" ? (
            <div className="space-y-4">
              <div className="flex items-start gap-3 rounded-lg border border-info/30 bg-info/5 p-4">
                <Lock className="mt-0.5 size-5 shrink-0 text-info" />
                <div className="space-y-1 text-sm">
                  <p className="font-medium text-foreground">This backup is encrypted</p>
                  <p className="text-muted-foreground">
                    Enter the password used when the file was created. The password stays in this
                    browser and is never stored. If you lose it, the backup cannot be recovered.
                  </p>
                </div>
              </div>

              {state.status === "encrypted" && state.error ? (
                <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
                  {state.error}
                </div>
              ) : null}

              <div className="space-y-1.5">
                <Label htmlFor="backup-password">Backup password</Label>
                <Input
                  id="backup-password"
                  type="password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && password) void handleDecrypt();
                  }}
                  autoFocus
                  disabled={state.status === "decrypting"}
                  autoComplete="current-password"
                />
              </div>

              {state.status === "decrypting" ? (
                <p className="text-sm text-muted-foreground">Decrypting and verifying…</p>
              ) : null}
            </div>
          ) : null}

          {state.status === "error" ? (
            <div className="space-y-3">
              <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-4">
                <div className="flex items-start gap-2 text-destructive">
                  <AlertTriangle className="mt-0.5 size-4 shrink-0" />
                  <div className="space-y-1">
                    <p className="text-sm font-medium">This file cannot be restored.</p>
                    <ul className="list-disc space-y-1 pl-4 text-sm">
                      {state.errors.map((error) => (
                        <li key={error}>{error}</li>
                      ))}
                    </ul>
                  </div>
                </div>
              </div>
              {state.warnings.length > 0 ? <WarningList warnings={state.warnings} /> : null}
            </div>
          ) : null}

          {state.status === "ready" ? (
            <>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <Badge variant="success">{state.preview.newRecords} new</Badge>
                <Badge variant="info">{state.preview.updatedRecords} existing</Badge>
                {state.preview.duplicateRecords > 0 ? (
                  <Badge variant="warning">{state.preview.duplicateRecords} duplicate(s)</Badge>
                ) : null}
                {state.preview.conflicts.length > 0 ? (
                  <Badge variant="warning">{state.preview.conflicts.length} conflict(s)</Badge>
                ) : null}
                <span className="text-muted-foreground">
                  {state.payload.exportedAt ? `Exported ${formatDateTime(state.payload.exportedAt)}` : "Export date unknown"}
                </span>
              </div>

              <div className="overflow-hidden rounded-lg border border-border">
                <table className="w-full text-sm">
                  <thead className="bg-muted/50 text-left text-xs uppercase tracking-wide text-muted-foreground">
                    <tr>
                      <th className="px-3 py-2 font-medium">Table</th>
                      <th className="px-3 py-2 text-right font-medium">In file</th>
                      <th className="px-3 py-2 text-right font-medium">Currently stored</th>
                    </tr>
                  </thead>
                  <tbody>
                    {TABLES.map((table) => {
                      const incoming = state.preview.incoming[table] ?? 0;
                      const current = state.preview.current[table] ?? 0;
                      if (incoming === 0 && current === 0) return null;
                      return (
                        <tr key={table} className="border-t border-border">
                          <td className="px-3 py-2">{TABLE_LABELS[table]}</td>
                          <td className="px-3 py-2 text-right tabular-nums">{incoming}</td>
                          <td className="px-3 py-2 text-right tabular-nums text-muted-foreground">{current}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {state.preview.warnings.length > 0 ? <WarningList warnings={state.preview.warnings} /> : null}
              {state.warnings.length > 0 ? <WarningList warnings={state.warnings} /> : null}

              <div className="space-y-2">
                <p className="text-sm font-medium">How should this be applied?</p>
                <div className="grid gap-2 sm:grid-cols-2">
                  <StrategyButton
                    active={strategy === "merge"}
                    title="Merge"
                    description="Keep current records. New records are added; matching ids keep the newest copy."
                    onClick={() => setStrategy("merge")}
                  />
                  <StrategyButton
                    active={strategy === "replace"}
                    title="Replace everything"
                    description="Delete all local records first, then load this file exactly as it was backed up."
                    destructive
                    onClick={() => setStrategy("replace")}
                  />
                </div>
              </div>

              {strategy === "replace" ? (
                <div className="space-y-3 rounded-lg border border-destructive/30 bg-destructive/5 p-4">
                  <p className="flex items-start gap-2 text-sm text-destructive">
                    <AlertTriangle className="mt-0.5 size-4 shrink-0" />
                    Everything currently on this device will be deleted. Download a copy first.
                  </p>
                  <Button type="button" variant="outline" size="sm" onClick={downloadCurrent}>
                    <HardDriveDownload className="size-4" />
                    Download current data first
                  </Button>
                  <label className="flex items-start gap-2 text-sm">
                    <Checkbox
                      checked={replaceConfirmed}
                      onCheckedChange={(checked) => setReplaceConfirmed(checked === true)}
                      aria-label="Confirm replacing all data"
                      className="mt-0.5"
                    />
                    <span>I understand that this replaces all local data.</span>
                  </label>
                </div>
              ) : (
                <Button type="button" variant="ghost" size="sm" onClick={downloadCurrent}>
                  <Database className="size-4" />
                  Download a backup of the current data
                </Button>
              )}
            </>
          ) : null}
        </DialogBody>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            Cancel
          </Button>
          {state.status === "encrypted" || state.status === "decrypting" ? (
            <Button
              type="button"
              onClick={() => void handleDecrypt()}
              disabled={!password || state.status === "decrypting"}
            >
              {state.status === "decrypting" ? "Decrypting…" : "Decrypt & preview"}
            </Button>
          ) : (
            <Button
              type="button"
              variant={strategy === "replace" ? "destructive" : "default"}
              onClick={handleConfirm}
              disabled={!canConfirm}
            >
              {busy ? "Restoring…" : strategy === "replace" ? "Replace all data" : "Merge into this device"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function StrategyButton({
  active,
  title,
  description,
  destructive,
  onClick,
}: {
  active: boolean;
  title: string;
  description: string;
  destructive?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={[
        "rounded-lg border p-3 text-left transition-colors",
        active
          ? destructive
            ? "border-destructive bg-destructive/5 ring-1 ring-destructive/40"
            : "border-primary bg-primary/5 ring-1 ring-primary/40"
          : "border-border hover:bg-accent",
      ].join(" ")}
    >
      <span className="block text-sm font-medium">{title}</span>
      <span className="mt-0.5 block text-xs text-muted-foreground">{description}</span>
    </button>
  );
}

function WarningList({ warnings }: { warnings: string[] }) {
  return (
    <div className="rounded-lg border border-warning/40 bg-warning/10 p-3">
      <ul className="list-disc space-y-1 pl-4 text-xs text-warning-foreground dark:text-warning">
        {warnings.map((warning) => (
          <li key={warning}>{warning}</li>
        ))}
      </ul>
    </div>
  );
}
