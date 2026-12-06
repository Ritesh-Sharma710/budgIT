import { useEffect, useRef, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { toast } from "sonner";
import {
  AlertTriangle,
  Clock,
  DatabaseBackup,
  FileSpreadsheet,
  FolderOpen,
  FolderX,
  HardDrive,
  LockKeyhole,
  ShieldCheck,
  Upload,
} from "lucide-react";
import { BackupCreateDialog } from "@/components/data/backup-create-dialog";
import { ExportExcelDialog } from "@/components/data/export-excel-dialog";
import { JsonRestoreDialog } from "@/components/data/json-restore-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import {
  AUTO_BACKUP_INTERVALS,
  BACKUP_STATUS_EVENT,
  chooseBackupFolder,
  dismissBackupReminder,
  forgetBackupFolder,
  getBackupReminder,
  readAutoBackupConfig,
  readAutoBackupState,
  writeAutoBackupConfig,
  type AutoBackupConfig,
  type AutoBackupDestination,
  type AutoBackupState,
  type BackupReminder,
} from "@/data/auto-backup";
import { countsByTable } from "@/data/backup";
import { isFileSystemAccessSupported } from "@/lib/fs-access";
import { formatDateTime } from "@/lib/date";
import { LAST_BACKUP_KEY, readPref } from "@/lib/prefs";

function intervalLabel(hours: number): string {
  if (hours === 6) return "Every 6 hours";
  if (hours === 12) return "Every 12 hours";
  if (hours === 24) return "Once a day";
  if (hours === 72) return "Every 3 days";
  if (hours === 168) return "Once a week";
  return `Every ${hours} hours`;
}

function statusBadge(state: AutoBackupState, hasBackup: boolean) {
  if (state.lastStatus === "failed") return <Badge variant="destructive">Last attempt failed</Badge>;
  if (state.lastStatus === "permission") return <Badge variant="warning">Folder permission needed</Badge>;
  if (state.lastStatus === "skipped") return <Badge variant="outline">Last check skipped</Badge>;
  if (state.lastStatus === "success" || hasBackup) return <Badge variant="success">Protected</Badge>;
  return <Badge variant="outline">No backup yet</Badge>;
}

export function BackupRecoveryPanel() {
  const supportsFolders = isFileSystemAccessSupported();
  const counts = useLiveQuery(() => countsByTable(), [], {});
  const hasData = Object.values(counts).some((count) => (count ?? 0) > 0);

  const [config, setConfig] = useState<AutoBackupConfig>(() => readAutoBackupConfig());
  const [state, setState] = useState<AutoBackupState>(() => readAutoBackupState());
  const [reminder, setReminder] = useState<BackupReminder | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [excelOpen, setExcelOpen] = useState(false);
  const [restoreOpen, setRestoreOpen] = useState(false);
  const [restoreFile, setRestoreFile] = useState<{ name: string; content: string } | null>(null);
  const [folderBusy, setFolderBusy] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const refresh = () => {
    setConfig(readAutoBackupConfig());
    setState(readAutoBackupState());
    setReminder(getBackupReminder(hasData));
  };

  useEffect(() => {
    refresh();
  }, [hasData]);

  useEffect(() => {
    const handler = () => refresh();
    window.addEventListener(BACKUP_STATUS_EVENT, handler);
    return () => window.removeEventListener(BACKUP_STATUS_EVENT, handler);
  }, [hasData]);

  const lastBackupAt = state.lastAt ?? readPref(LAST_BACKUP_KEY);
  const hasBackup = Boolean(lastBackupAt);
  const effectiveDestination: AutoBackupDestination = supportsFolders
    ? config.destination
    : "download";
  const nextDue =
    state.lastAt && Number.isFinite(Date.parse(state.lastAt))
      ? new Date(Date.parse(state.lastAt) + config.intervalHours * 3_600_000)
      : null;
  const nextDueLabel = nextDue
    ? nextDue.getTime() <= Date.now()
      ? "Due now"
      : formatDateTime(nextDue.toISOString())
    : "After the first backup";

  const updateConfig = (patch: Partial<AutoBackupConfig>) => {
    const next = writeAutoBackupConfig(patch);
    setConfig(next);
    setState(readAutoBackupState());
    setReminder(getBackupReminder(hasData));
  };

  const handleChooseFolder = async () => {
    setFolderBusy(true);
    try {
      const handle = await chooseBackupFolder();
      if (handle) {
        toast.success(`Backups will be saved to “${handle.name}”.`);
        updateConfig({ destination: "folder" });
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not open that folder.");
    } finally {
      setFolderBusy(false);
    }
  };

  const handleForgetFolder = async () => {
    setFolderBusy(true);
    try {
      await forgetBackupFolder();
      updateConfig({ destination: supportsFolders ? "folder" : "download" });
      toast.success("The backup folder was forgotten. Existing files are untouched.");
    } catch {
      toast.error("Could not forget the backup folder.");
    } finally {
      setFolderBusy(false);
    }
  };

  const handleRestoreFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (fileInputRef.current) fileInputRef.current.value = "";
    if (!file) return;
    try {
      const content = await file.text();
      setRestoreFile({ name: file.name, content });
      setRestoreOpen(true);
    } catch {
      toast.error("Could not read that backup file.");
    }
  };

  return (
    <div className="space-y-5">
      {reminder ? (
        <div className="flex flex-col gap-3 rounded-xl border border-warning/40 bg-warning/10 p-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-2">
            <AlertTriangle className="mt-0.5 size-5 shrink-0 text-warning-foreground dark:text-warning" />
            <div>
              <p className="text-sm font-medium">Backup reminder</p>
              <p className="text-sm text-muted-foreground">{reminder.message}</p>
            </div>
          </div>
          <div className="flex shrink-0 flex-wrap gap-2">
            <Button size="sm" onClick={() => setCreateOpen(true)}>
              <DatabaseBackup className="size-4" />
              Create backup
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                dismissBackupReminder();
                refresh();
              }}
            >
              Dismiss for today
            </Button>
          </div>
        </div>
      ) : null}

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ShieldCheck className="size-5 text-primary" />
              <CardTitle>Backup &amp; recovery</CardTitle>
            </div>
            {statusBadge(state, hasBackup)}
          </div>
          <CardDescription>
            Keep a complete copy of your data on this device or in a folder you own. Nothing is
            uploaded to a server.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <div className="rounded-lg border border-border bg-muted/30 px-3 py-2">
              <p className="flex items-center gap-1 text-xs text-muted-foreground">
                <Clock className="size-3.5" />
                Last backup
              </p>
              <p className="mt-0.5 text-sm font-medium">
                {lastBackupAt ? formatDateTime(lastBackupAt) : "Never"}
              </p>
            </div>
            <div className="rounded-lg border border-border bg-muted/30 px-3 py-2">
              <p className="flex items-center gap-1 text-xs text-muted-foreground">
                <HardDrive className="size-3.5" />
                Destination
              </p>
              <p className="mt-0.5 truncate text-sm font-medium">
                {effectiveDestination === "folder"
                  ? state.folderName
                    ? `Folder: ${state.folderName}`
                    : "Folder not connected"
                  : "Browser download"}
              </p>
            </div>
            <div className="rounded-lg border border-border bg-muted/30 px-3 py-2">
              <p className="flex items-center gap-1 text-xs text-muted-foreground">
                <DatabaseBackup className="size-3.5" />
                Automatic backup
              </p>
              <p className="mt-0.5 text-sm font-medium">
                {config.enabled ? `On · ${intervalLabel(config.intervalHours)}` : "Off"}
              </p>
            </div>
          </div>

          {state.lastError ? (
            <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
              {state.lastError}
            </div>
          ) : null}

          <div className="flex flex-wrap gap-2">
            <Button onClick={() => setCreateOpen(true)}>
              <DatabaseBackup className="size-4" />
              Create backup
            </Button>
            <Button variant="outline" onClick={() => fileInputRef.current?.click()}>
              <Upload className="size-4" />
              Restore backup
            </Button>
            <Button variant="outline" onClick={() => setExcelOpen(true)}>
              <FileSpreadsheet className="size-4" />
              Export Excel
            </Button>
          </div>

          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            className="hidden"
            onChange={handleRestoreFile}
          />

          <p className="text-xs text-muted-foreground">
            Restoring shows a preview first. You can merge new records or replace everything, and
            encrypted files ask for their password before anything is written.
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <FolderOpen className="size-5 text-primary" />
            <CardTitle>Automatic backup</CardTitle>
          </div>
          <CardDescription>
            Back up after significant changes and on a schedule. Folder access is requested
            explicitly and can be revoked at any time.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-col gap-3 py-1 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="text-sm font-medium">Turn on automatic backups</p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {config.enabled
                  ? `Next check: ${nextDueLabel}. Redundant writes are skipped.`
                  : "Off by default. Manual backups still work normally."}
              </p>
            </div>
            <Switch
              checked={config.enabled}
              onCheckedChange={(enabled) => {
                updateConfig({ enabled });
                if (enabled && effectiveDestination === "folder" && !state.folderName) {
                  toast.info("Choose a backup folder to start automatic folder backups.");
                }
              }}
              aria-label="Turn on automatic backups"
            />
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <p className="text-sm font-medium">How often</p>
              <Select
                value={String(config.intervalHours)}
                onValueChange={(value) => updateConfig({ intervalHours: Number(value) })}
              >
                <SelectTrigger aria-label="Automatic backup interval">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {AUTO_BACKUP_INTERVALS.map((hours) => (
                    <SelectItem key={hours} value={String(hours)}>
                      {intervalLabel(hours)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <p className="text-sm font-medium">Where</p>
              <Select
                value={effectiveDestination}
                onValueChange={(value) => updateConfig({ destination: value as AutoBackupDestination })}
              >
                <SelectTrigger aria-label="Automatic backup destination">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="folder" disabled={!supportsFolders}>
                    Save to a folder
                  </SelectItem>
                  <SelectItem value="download">Download a file</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          {supportsFolders ? (
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-muted/30 p-3">
              <div className="min-w-0 flex-1 text-sm">
                <p className="font-medium">Backup folder</p>
                <p className="truncate text-xs text-muted-foreground">
                  {state.folderName ? state.folderName : "No folder connected yet."}
                </p>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={folderBusy}
                onClick={handleChooseFolder}
              >
                <FolderOpen className="size-4" />
                {state.folderName ? "Change folder" : "Choose folder"}
              </Button>
              {state.folderName ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={folderBusy}
                  onClick={handleForgetFolder}
                >
                  <FolderX className="size-4" />
                  Forget
                </Button>
              ) : null}
            </div>
          ) : (
            <div className="rounded-lg border border-border bg-muted/30 p-3 text-xs text-muted-foreground">
              This browser does not support folder access. Automatic backups can still download a
              file, or use <strong>Create backup</strong> for the manual fallback.
            </div>
          )}

          <p className="text-xs text-muted-foreground">
            Automatic backups are plain JSON because no password is ever stored. Use{" "}
            <strong>Create backup</strong> with encryption for a password-protected copy.
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <LockKeyhole className="size-5 text-primary" />
            <CardTitle>Encryption &amp; safety</CardTitle>
          </div>
        </CardHeader>
        <CardContent className="space-y-2 text-sm text-muted-foreground">
          <p>
            Encrypted backups use AES-256-GCM with a PBKDF2-SHA-256 key derived from your password
            and a fresh random salt. Every file gets a unique 96-bit IV.
          </p>
          <p>
            The password and derived key are never stored. If you lose the password, the encrypted
            file cannot be recovered — keep a second unencrypted or differently protected copy.
          </p>
          <p>
            Excel exports are ordinary `.xlsx` files and are never encrypted. Do not treat them as
            secure backups of sensitive data.
          </p>
        </CardContent>
      </Card>

      <BackupCreateDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        onCreated={() => {
          refresh();
          setState(readAutoBackupState());
        }}
      />
      <ExportExcelDialog open={excelOpen} onOpenChange={setExcelOpen} />
      <JsonRestoreDialog
        open={restoreOpen}
        onOpenChange={(open) => {
          setRestoreOpen(open);
          if (!open) setRestoreFile(null);
        }}
        fileName={restoreFile?.name ?? ""}
        content={restoreFile?.content ?? null}
        onRestored={() => refresh()}
      />
    </div>
  );
}
