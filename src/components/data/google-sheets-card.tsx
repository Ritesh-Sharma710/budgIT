import { useEffect, useState } from "react";
import { toast } from "sonner";
import {
  AlertTriangle,
  CheckCircle2,
  Cloud,
  ExternalLink,
  FileSpreadsheet,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Unplug,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/dialog";
import { GoogleSheetsConnectDialog } from "./google-sheets-connect-dialog";
import { friendlyGoogleError } from "@/google/errors";
import { disconnect, preloadGoogle, syncNowManual } from "@/google/service";
import { useSyncStore } from "@/state/sync";
import { formatDateTime } from "@/lib/date";
import type { SyncResult } from "@/google/types";

function recordsLabel(count: number): string {
  return `${count} record${count === 1 ? "" : "s"}`;
}

function syncSummary(result: SyncResult): string {
  if (
    result.pulled === 0 &&
    result.pushed === 0 &&
    result.localDeletions === 0 &&
    result.remoteDeletions === 0 &&
    result.conflicts.length === 0
  ) {
    return "Already up to date.";
  }
  const parts = [`Pulled ${recordsLabel(result.pulled)}`, `pushed ${recordsLabel(result.pushed)}`];
  if (result.localDeletions + result.remoteDeletions > 0) {
    parts.push(`${result.localDeletions + result.remoteDeletions} deletion(s) synced`);
  }
  if (result.conflicts.length > 0) {
    parts.push(`${result.conflicts.length} conflict(s) resolved`);
  }
  if (result.warnings.length > 0) {
    parts.push(`${result.warnings.length} warning(s)`);
  }
  return `${parts.join(" · ")}.`;
}

/**
 * Google Sheets settings card on the Data & Storage page.
 *
 * The spreadsheet is an optional, user-owned cloud mirror. Local IndexedDB is
 * always the fast cache, so the app keeps working when Google is unavailable.
 */
export function GoogleSheetsCard() {
  const configured = useSyncStore((state) => state.configured);
  const gisReady = useSyncStore((state) => state.gisReady);
  const connection = useSyncStore((state) => state.connection);
  const status = useSyncStore((state) => state.status);
  const message = useSyncStore((state) => state.message);
  const lastSyncedAt = useSyncStore((state) => state.lastSyncedAt);
  const summary = useSyncStore((state) => state.lastSummary);
  const conflicts = useSyncStore((state) => state.conflicts);

  const [connectOpen, setConnectOpen] = useState(false);
  const [disconnectOpen, setDisconnectOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (configured) preloadGoogle();
  }, [configured]);

  const handleSync = async () => {
    setBusy(true);
    try {
      const result = await syncNowManual();
      if (result) toast.success(`Sync complete. ${syncSummary(result)}`);
    } catch (error) {
      toast.error(friendlyGoogleError(error));
    } finally {
      setBusy(false);
    }
  };

  const handleDisconnect = async () => {
    try {
      await disconnect();
      toast.success("Google Sheets disconnected. Your data stays on this device.");
    } catch (error) {
      toast.error(friendlyGoogleError(error));
    }
  };

  const connected = connection !== null;

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <FileSpreadsheet className="size-5 text-primary" />
            <CardTitle>Google Sheets sync</CardTitle>
          </div>
          {!configured ? (
            <Badge variant="warning">Setup needed</Badge>
          ) : !connected ? (
            <Badge variant="outline">Not connected</Badge>
          ) : status === "synced" ? (
            <Badge variant="success">
              <CheckCircle2 className="size-3" />
              Synced
            </Badge>
          ) : status === "syncing" ? (
            <Badge variant="info">
              <Loader2 className="size-3 animate-spin" />
              Syncing
            </Badge>
          ) : status === "error" ? (
            <Badge variant="destructive">
              <AlertTriangle className="size-3" />
              Sync issue
            </Badge>
          ) : status === "offline" ? (
            <Badge variant="warning">Offline</Badge>
          ) : (
            <Badge variant="info">Connected</Badge>
          )}
        </div>
        <CardDescription>
          Keep a structured spreadsheet in your own Google Drive as a cloud mirror. IndexedDB
          remains the local cache, so the app stays usable offline.
        </CardDescription>
      </CardHeader>

      <CardContent className="space-y-4">
        {!configured ? (
          <div className="space-y-3 rounded-lg border border-warning/40 bg-warning/10 p-4 text-sm">
            <div className="flex items-start gap-3">
              <AlertTriangle className="mt-0.5 size-5 shrink-0 text-warning-foreground dark:text-warning" />
              <div className="space-y-1">
                <p className="font-medium text-foreground">Google sign-in is not configured</p>
                <p className="text-muted-foreground">
                  The app still works fully offline with local storage. To enable Sheets sync,
                  add a Google OAuth client ID to this build.
                </p>
              </div>
            </div>
            <ol className="list-decimal space-y-1.5 pl-8 text-xs text-muted-foreground">
              <li>Create a <strong>Web application</strong> OAuth client in Google Cloud Console.</li>
              <li>Enable the <strong>Google Sheets API</strong> and <strong>Google Drive API</strong>.</li>
              <li>
                Add this site&apos;s origin (for example{" "}
                <code className="rounded bg-muted px-1 py-0.5">http://localhost:5173</code>) to
                Authorized JavaScript origins.
              </li>
              <li>
                Set <code className="rounded bg-muted px-1 py-0.5">VITE_GOOGLE_CLIENT_ID</code> in{" "}
                <code className="rounded bg-muted px-1 py-0.5">.env.local</code> and restart the dev
                server.
              </li>
            </ol>
            <p className="text-xs text-muted-foreground">
              No client secret or backend is needed. See{" "}
              <code className="rounded bg-muted px-1 py-0.5">docs/GOOGLE_SHEETS.md</code> for the
              full guide.
            </p>
          </div>
        ) : null}

        {configured && !connected ? (
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              Sign in with Google to create a budgIT spreadsheet or choose one the app already
              created. Nothing is uploaded until you confirm the first sync.
            </p>
            <Button
              size="sm"
              disabled={!gisReady || busy}
              onClick={() => setConnectOpen(true)}
              className="w-full sm:w-auto"
            >
              {!gisReady ? <Loader2 className="animate-spin" /> : <Cloud />}
              {!gisReady ? "Loading Google sign-in…" : "Connect Google Sheets"}
            </Button>
          </div>
        ) : null}

        {connected ? (
          <>
            <div className="rounded-lg border border-border bg-muted/30 p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 space-y-0.5">
                  <p className="truncate font-medium text-foreground">{connection.spreadsheetName}</p>
                  <p className="truncate text-xs text-muted-foreground">
                    {connection.accountName} · {connection.accountEmail}
                  </p>
                </div>
                <Button variant="outline" size="sm" asChild>
                  <a href={connection.spreadsheetUrl} target="_blank" rel="noreferrer">
                    <ExternalLink />
                    Open sheet
                  </a>
                </Button>
              </div>

              <dl className="mt-3 grid grid-cols-1 gap-2 text-xs sm:grid-cols-2">
                <div>
                  <dt className="text-muted-foreground">Last successful sync</dt>
                  <dd className="font-medium">
                    {lastSyncedAt ? formatDateTime(lastSyncedAt) : "Not synced yet"}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">Where records live</dt>
                  <dd className="font-medium">Local cache + your spreadsheet</dd>
                </div>
              </dl>

              {summary ? (
                <p className="mt-3 border-t border-border pt-2 text-xs text-muted-foreground">
                  Last run: {summary.pulled} pulled · {summary.pushed} pushed
                  {summary.conflicts > 0 ? ` · ${summary.conflicts} conflict(s) resolved` : ""}
                  {summary.warnings > 0 ? ` · ${summary.warnings} warning(s)` : ""}
                </p>
              ) : null}
            </div>

            {message && (status === "error" || status === "offline") ? (
              <div
                className={
                  status === "error"
                    ? "rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive"
                    : "rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm"
                }
              >
                <div className="flex items-start gap-2">
                  {status === "error" ? (
                    <AlertTriangle className="mt-0.5 size-4 shrink-0" />
                  ) : (
                    <Cloud className="mt-0.5 size-4 shrink-0" />
                  )}
                  <div className="space-y-2">
                    <p>{message}</p>
                    {status === "error" ? (
                      <Button size="sm" variant="outline" onClick={() => void handleSync()} disabled={busy}>
                        {busy ? <Loader2 className="animate-spin" /> : <RefreshCw />}
                        Reconnect &amp; sync
                      </Button>
                    ) : null}
                  </div>
                </div>
              </div>
            ) : null}

            {conflicts.length > 0 ? (
              <details className="rounded-lg border border-border bg-background p-3 text-sm">
                <summary className="cursor-pointer font-medium">
                  {conflicts.length} conflict{conflicts.length === 1 ? "" : "s"} resolved
                  automatically
                </summary>
                <ul className="mt-2 space-y-1 text-xs text-muted-foreground">
                  {conflicts.slice(0, 8).map((conflict) => (
                    <li key={`${conflict.table}:${conflict.id}`} className="truncate">
                      <span className="font-medium text-foreground">{conflict.label}</span> (
                      {conflict.table}) —{" "}
                      {conflict.resolution === "remote"
                        ? "newer spreadsheet copy kept"
                        : "newer device copy kept"}
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}

            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" onClick={() => void handleSync()} disabled={busy || status === "syncing"}>
                {busy || status === "syncing" ? (
                  <Loader2 className="animate-spin" />
                ) : (
                  <RefreshCw />
                )}
                Sync now
              </Button>
              <Button variant="outline" size="sm" onClick={() => setConnectOpen(true)} disabled={busy}>
                Change spreadsheet
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="text-destructive hover:text-destructive"
                onClick={() => setDisconnectOpen(true)}
                disabled={busy}
              >
                <Unplug />
                Disconnect
              </Button>
            </div>

            <p className="flex items-start gap-2 text-xs text-muted-foreground">
              <ShieldCheck className="mt-0.5 size-3.5 shrink-0" />
              Access is limited to spreadsheets budgIT creates. The Google access token is kept in
              memory and never saved; only the spreadsheet name and account email are stored on
              this device.
            </p>
          </>
        ) : null}

        {configured ? (
          <p className="text-xs text-muted-foreground">
            Disconnecting keeps the spreadsheet in your Drive. Google access is revoked, and the
            app stops syncing to it until you reconnect.
          </p>
        ) : null}
      </CardContent>

      <GoogleSheetsConnectDialog open={connectOpen} onOpenChange={setConnectOpen} />

      <ConfirmDialog
        open={disconnectOpen}
        onOpenChange={setDisconnectOpen}
        title="Disconnect Google Sheets?"
        description="Your local data stays on this device and the spreadsheet stays in your Google Drive. Google access will be revoked, so syncing stops until you reconnect."
        confirmLabel="Disconnect"
        destructive
        onConfirm={handleDisconnect}
      />
    </Card>
  );
}
