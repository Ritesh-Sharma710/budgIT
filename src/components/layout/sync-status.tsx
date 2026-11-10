import { Link } from "react-router-dom";
import { AlertTriangle, CheckCircle2, Cloud, CloudOff, Loader2 } from "lucide-react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useSettings } from "@/state/hooks";
import { useSyncStore } from "@/state/sync";
import { formatDateTime } from "@/lib/date";
import { cn } from "@/lib/utils";

/**
 * Tiny sync indicator for the sidebar and top bar. It intentionally shows
 * nothing in local-only mode — there is no cloud state to report.
 */
export function SyncStatus({
  compact = false,
  className,
}: {
  compact?: boolean;
  className?: string;
}) {
  const storageMode = useSettings().storageMode;
  const status = useSyncStore((state) => state.status);
  const message = useSyncStore((state) => state.message);
  const lastSyncedAt = useSyncStore((state) => state.lastSyncedAt);

  if (storageMode !== "google-sheets") return null;

  const { label, icon: Icon, tone, spin } = describeStatus(status);

  const detail = (() => {
    if (status === "error" || status === "offline") return message ?? label;
    if (lastSyncedAt) return `Last synced ${formatDateTime(lastSyncedAt)}.`;
    return message ?? "Not synced yet.";
  })();

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Link
          to="/data"
          aria-label={`Google Sheets sync: ${label}. ${detail}`}
          className={cn(
            "inline-flex h-8 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium transition-colors",
            tone,
            className,
          )}
        >
          <Icon className={cn("size-3.5 shrink-0", spin && "animate-spin")} />
          <span className={compact ? "hidden sm:inline" : "inline"}>{label}</span>
        </Link>
      </TooltipTrigger>
      <TooltipContent>{detail}</TooltipContent>
    </Tooltip>
  );
}

function describeStatus(status: ReturnType<typeof useSyncStore.getState>["status"]): {
  label: string;
  icon: typeof Cloud;
  tone: string;
  spin?: boolean;
} {
  switch (status) {
    case "syncing":
      return {
        label: "Syncing",
        icon: Loader2,
        tone: "border-border bg-muted text-muted-foreground",
        spin: true,
      };
    case "synced":
      return {
        label: "Synced",
        icon: CheckCircle2,
        tone: "border-success/30 bg-success/10 text-success",
      };
    case "error":
      return {
        label: "Sync issue",
        icon: AlertTriangle,
        tone: "border-destructive/30 bg-destructive/10 text-destructive",
      };
    case "offline":
      return {
        label: "Offline",
        icon: CloudOff,
        tone: "border-warning/40 bg-warning/15 text-warning-foreground dark:text-warning",
      };
    case "not_connected":
      return {
        label: "Not connected",
        icon: CloudOff,
        tone: "border-border bg-muted text-muted-foreground",
      };
    default:
      return {
        label: "Google Sheets",
        icon: Cloud,
        tone: "border-border bg-muted text-muted-foreground",
      };
  }
}
