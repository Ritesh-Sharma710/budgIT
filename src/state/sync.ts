import { create } from "zustand";
import { isGoogleConfigured } from "@/google/config";
import { readConnection } from "@/google/connection";
import type { ConnectionInfo, SyncConflict, SyncResult } from "@/google/types";
import type { TableName } from "@/data/db";

export type SyncUiStatus = "idle" | "syncing" | "synced" | "error" | "offline" | "not_connected";

export interface SyncSummary {
  pulled: number;
  pushed: number;
  localDeletions: number;
  remoteDeletions: number;
  conflicts: number;
  warnings: number;
  at: string;
}

interface SyncState {
  configured: boolean;
  gisReady: boolean;
  connection: ConnectionInfo | null;
  status: SyncUiStatus;
  message: string | null;
  lastSyncedAt: string | null;
  lastSummary: SyncSummary | null;
  conflicts: SyncConflict[];
  remoteCounts: Partial<Record<TableName, number>> | null;

  setGisReady: (ready: boolean) => void;
  setConnection: (connection: ConnectionInfo | null) => void;
  setStatus: (status: SyncUiStatus, message?: string | null) => void;
  setSynced: (result: SyncResult, remoteCounts?: Partial<Record<TableName, number>>) => void;
  setError: (message: string) => void;
  setOffline: (message?: string) => void;
  reset: () => void;
}

const initialConnection = readConnection();

export const useSyncStore = create<SyncState>((set) => ({
  configured: isGoogleConfigured(),
  gisReady: false,
  connection: initialConnection,
  status: initialConnection ? "idle" : "not_connected",
  message: null,
  lastSyncedAt: null,
  lastSummary: null,
  conflicts: [],
  remoteCounts: null,

  setGisReady: (ready) => set({ gisReady: ready }),
  setConnection: (connection) =>
    set({
      connection,
      status: connection ? "idle" : "not_connected",
      message: connection ? null : "Connect Google Sheets to start syncing.",
    }),
  setStatus: (status, message = null) => set({ status, message }),
  setSynced: (result, remoteCounts) =>
    set({
      status: "synced",
      message: null,
      lastSyncedAt: result.lastSyncedAt,
      conflicts: result.conflicts,
      remoteCounts: remoteCounts ?? null,
      lastSummary: {
        pulled: result.pulled,
        pushed: result.pushed,
        localDeletions: result.localDeletions,
        remoteDeletions: result.remoteDeletions,
        conflicts: result.conflicts.length,
        warnings: result.warnings.length,
        at: result.lastSyncedAt,
      },
    }),
  setError: (message) => set({ status: "error", message }),
  setOffline: (message = "You are offline. Changes stay on this device and sync when you reconnect.") =>
    set({ status: "offline", message }),
  reset: () =>
    set({
      connection: null,
      status: "not_connected",
      message: null,
      lastSyncedAt: null,
      lastSummary: null,
      conflicts: [],
      remoteCounts: null,
    }),
}));
