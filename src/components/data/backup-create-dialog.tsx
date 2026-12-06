import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Download, FolderOpen, LockKeyhole, ShieldCheck } from "lucide-react";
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
import { Switch } from "@/components/ui/switch";
import {
  chooseBackupFolder,
  createBackupFile,
  getConnectedFolderName,
  type AutoBackupDestination,
} from "@/data/auto-backup";
import { isFileSystemAccessSupported } from "@/lib/fs-access";
import { cn } from "@/lib/utils";

export interface BackupCreateDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: () => void;
}

export function BackupCreateDialog({ open, onOpenChange, onCreated }: BackupCreateDialogProps) {
  const [destination, setDestination] = useState<AutoBackupDestination>("download");
  const [encrypted, setEncrypted] = useState(false);
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [folderName, setFolderName] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const supportsFolders = isFileSystemAccessSupported();

  useEffect(() => {
    if (!open) return;
    setDestination("download");
    setEncrypted(false);
    setPassword("");
    setConfirmPassword("");
    setError(null);
    setFolderName(getConnectedFolderName());
  }, [open]);

  const handleChooseFolder = async () => {
    setError(null);
    try {
      const handle = await chooseBackupFolder();
      if (handle) {
        setFolderName(handle.name);
        setDestination("folder");
        toast.success(`Backups will be saved to “${handle.name}”.`);
      }
    } catch (chooseError) {
      setError(
        chooseError instanceof Error ? chooseError.message : "Could not open that folder.",
      );
    }
  };

  const handleCreate = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);

    if (encrypted) {
      if (password.length < 8) {
        setError("Use a password of at least 8 characters.");
        return;
      }
      if (password !== confirmPassword) {
        setError("The two passwords do not match.");
        return;
      }
    }

    setBusy(true);
    try {
      const result = await createBackupFile({
        destination,
        encryption: encrypted ? { password } : null,
      });
      if (result.status === "success") {
        toast.success(result.message);
        onCreated();
        onOpenChange(false);
      } else {
        setError(result.message);
        toast.error(result.message);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl">
        <form onSubmit={handleCreate}>
          <DialogHeader>
            <DialogTitle>Create a backup</DialogTitle>
            <DialogDescription>
              A complete JSON copy of every record on this device. Keep it somewhere safe.
            </DialogDescription>
          </DialogHeader>

          <DialogBody className="space-y-5">
            <div className="space-y-2">
              <p className="text-sm font-medium">Where should it go?</p>
              <div className="grid gap-2 sm:grid-cols-2">
                <button
                  type="button"
                  onClick={() => setDestination("download")}
                  aria-pressed={destination === "download"}
                  className={cn(
                    "rounded-lg border p-3 text-left transition-colors",
                    destination === "download"
                      ? "border-primary bg-primary/5 ring-1 ring-primary/40"
                      : "border-border hover:bg-accent",
                  )}
                >
                  <span className="flex items-center gap-2 text-sm font-medium">
                    <Download className="size-4" />
                    Download a file
                  </span>
                  <span className="mt-0.5 block text-xs text-muted-foreground">
                    Works in every browser. You choose where the browser saves it.
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => setDestination("folder")}
                  disabled={!supportsFolders}
                  aria-pressed={destination === "folder"}
                  className={cn(
                    "rounded-lg border p-3 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50",
                    destination === "folder"
                      ? "border-primary bg-primary/5 ring-1 ring-primary/40"
                      : "border-border hover:bg-accent",
                  )}
                >
                  <span className="flex items-center gap-2 text-sm font-medium">
                    <FolderOpen className="size-4" />
                    Save to a folder
                  </span>
                  <span className="mt-0.5 block text-xs text-muted-foreground">
                    {supportsFolders
                      ? "Keep a copy in a folder you own. Also used by automatic backups."
                      : "Folder access is not supported in this browser."}
                  </span>
                </button>
              </div>
            </div>

            {destination === "folder" ? (
              <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-muted/30 p-3">
                <div className="min-w-0 flex-1 text-sm">
                  <p className="font-medium">Backup folder</p>
                  <p className="truncate text-xs text-muted-foreground">
                    {folderName ? folderName : "No folder connected yet."}
                  </p>
                </div>
                <Button type="button" variant="outline" size="sm" onClick={handleChooseFolder}>
                  <FolderOpen className="size-4" />
                  {folderName ? "Change folder" : "Choose folder"}
                </Button>
              </div>
            ) : null}

            <div className="space-y-3 rounded-lg border border-border p-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="flex items-center gap-2 text-sm font-medium">
                    <LockKeyhole className="size-4 text-primary" />
                    Encrypt this backup
                    <Badge variant="outline">AES-256-GCM</Badge>
                  </p>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    Password-protect the file. The password is never stored. If you lose it, the
                    backup cannot be recovered.
                  </p>
                </div>
                <Switch
                  checked={encrypted}
                  onCheckedChange={setEncrypted}
                  aria-label="Encrypt this backup"
                />
              </div>

              {encrypted ? (
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="backup-password">Password</Label>
                    <Input
                      id="backup-password"
                      type="password"
                      value={password}
                      onChange={(event) => setPassword(event.target.value)}
                      autoComplete="new-password"
                      placeholder="At least 8 characters"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="backup-password-confirm">Confirm password</Label>
                    <Input
                      id="backup-password-confirm"
                      type="password"
                      value={confirmPassword}
                      onChange={(event) => setConfirmPassword(event.target.value)}
                      autoComplete="new-password"
                      placeholder="Repeat the password"
                    />
                  </div>
                </div>
              ) : null}
            </div>

            {error ? (
              <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
                {error}
              </div>
            ) : null}

            <div className="flex items-start gap-2 text-xs text-muted-foreground">
              <ShieldCheck className="mt-0.5 size-4 shrink-0 text-primary" />
              <p>
                JSON backups include transactions, categories, payment methods, budgets, goals,
                recurring rules and settings. Excel exports are separate and are never encrypted.
              </p>
            </div>
          </DialogBody>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? "Creating…" : encrypted ? "Create encrypted backup" : "Create backup"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
