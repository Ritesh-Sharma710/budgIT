import type { StorageMode } from "@/domain/types";
import type { StorageAdapter } from "./types";
import { localAdapter } from "./local";
import { googleSheetsAdapter } from "./google-sheets";

/**
 * Adapter registry. Pages ask for the adapter that matches the current
 * `storageMode`; they never branch on where data is stored.
 */
const adapters: Record<StorageMode, StorageAdapter> = {
  local: localAdapter,
  "google-sheets": googleSheetsAdapter,
};

export function getStorageAdapter(mode: StorageMode): StorageAdapter {
  return adapters[mode] ?? localAdapter;
}

export const storageAdapters = adapters;
export type { StorageAdapter, StorageState } from "./types";
