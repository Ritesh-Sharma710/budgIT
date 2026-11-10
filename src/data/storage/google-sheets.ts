import type { StorageAdapter, StorageState } from "./types";
import { localAdapter } from "./local";
import { isGoogleConfigured } from "@/google/config";
import { getAccessTokenSilently } from "@/google/auth";
import { createGoogleTransport } from "@/google/client";
import { readConnection } from "@/google/connection";
import { clearRemoteData } from "@/google/sync";
import { settingsRepo } from "@/data/repositories";
import { useSyncStore } from "@/state/sync";

/**
 * Google Sheets storage adapter.
 *
 * IndexedDB remains the fast local cache that every page reads; the spreadsheet
 * is the user-owned cloud mirror. Import/export/counts therefore delegate to the
 * local adapter, while `clearAll` also clears the spreadsheet so an explicit
 * "erase everything" cannot be undone by the next sync.
 */
export const googleSheetsAdapter: StorageAdapter = {
  mode: "google-sheets",
  label: "Google Sheets",
  description:
    "Keep a structured spreadsheet in your own Google Drive. Local data stays the fast cache; changes sync to the sheet.",

  isAvailable() {
    return isGoogleConfigured() && typeof indexedDB !== "undefined";
  },

  async status(): Promise<StorageState> {
    const connection = readConnection();
    const settings = await settingsRepo.get();
    const state = useSyncStore.getState();
    return {
      mode: "google-sheets",
      syncStatus: state.status === "not_connected" ? "idle" : state.status,
      lastSyncedAt: settings.lastSyncedAt ?? null,
      message:
        state.message ??
        (connection
          ? `Connected to “${connection.spreadsheetName}”.`
          : "Not connected to Google Sheets yet."),
    };
  },

  exportAll: localAdapter.exportAll,
  previewImport: localAdapter.previewImport,
  importAll: localAdapter.importAll,
  counts: localAdapter.counts,

  async clearAll(): Promise<void> {
    const connection = readConnection();
    if (connection) {
      // Clear the cloud copy first. If Google cannot be reached, the local data
      // is left intact so the next sync cannot resurrect erased records.
      const transport = createGoogleTransport(() => getAccessTokenSilently());
      await clearRemoteData(transport, connection.spreadsheetId);
    }
    await localAdapter.clearAll();
  },
};
