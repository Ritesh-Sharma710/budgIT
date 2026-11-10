/**
 * Dexie implementation of the sync engine's local boundary.
 *
 * IndexedDB remains the fast, offline-capable cache that every page reads from.
 * The sync engine only writes the records that actually changed, inside a
 * single transaction, so a failed push never leaves the UI half-updated.
 */

import { db, TABLES } from "@/data/db";
import { collectAll, type BackupData } from "@/data/backup";
import { settingsRepo } from "@/data/repositories";
import type { MergePlan, SyncLocalStore } from "./types";

export const dexieSyncStore: SyncLocalStore = {
  readAll(): Promise<BackupData> {
    return collectAll();
  },

  async applyPlan(plan: MergePlan): Promise<void> {
    await db.transaction(
      "rw",
      TABLES.map((table) => db.table(table)),
      async () => {
        for (const table of TABLES) {
          const writes = plan.localWrites[table];
          if (writes && writes.length > 0) {
            await db.table(table).bulkPut(writes);
          }
          const deletes = plan.localDeletes[table];
          if (deletes && deletes.length > 0) {
            await db.table(table).bulkDelete(deletes);
          }
        }
      },
    );
  },

  async replaceAll(data: BackupData): Promise<void> {
    await db.transaction(
      "rw",
      TABLES.map((table) => db.table(table)),
      async () => {
        for (const table of TABLES) {
          await db.table(table).clear();
          const rows = (data as unknown as Record<string, unknown[]>)[table];
          if (rows && rows.length > 0) {
            await db.table(table).bulkPut(rows);
          }
        }
      },
    );
  },

  async setLastSyncedAt(at: string): Promise<void> {
    await settingsRepo.setLastSyncedAt(at);
  },
};
