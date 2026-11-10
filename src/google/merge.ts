/**
 * Deterministic merge between the local cache and a spreadsheet snapshot.
 *
 * Rules
 * -----
 * - Newest `updatedAt` wins.
 * - A tie goes to the spreadsheet, because a manual edit in the sheet should
 *   not be silently overwritten by an older local copy.
 * - Both sides changed since the last sync → recorded as a conflict, with the
 *   newest value winning. The UI shows a summary instead of silently hiding it.
 * - Deletions are explicit tombstones (`_Deleted`) and are also inferred from
 *   the last successful sync time when a record is missing on one side.
 * - On the very first connection, the spreadsheet wins for system reference
 *   data and settings, so seeded defaults do not overwrite a customised sheet.
 *   The user can choose "copy this device" instead when that is what they want.
 */

import type { AppSettings } from "@/domain/types";
import type { BackupData } from "@/data/backup";
import { EMPTY_DATA } from "@/data/backup";
import type { TableName } from "@/data/db";
import { TABLES } from "@/data/db";
import { defaultSettings } from "@/data/defaults";
import { nowISO } from "@/lib/date";
import { DATA_TABLE_NAMES, recordLabel, recordsEqualAny, settingsContentEqual } from "./schema";
import type {
  MergePlan,
  RemoteSnapshot,
  RemoteTombstone,
  SyncConflict,
  SyncOptions,
  SyncPreview,
  TableDeletes,
  TableWrites,
} from "./types";

type SyncRecord = { id: string; updatedAt: string } & Record<string, unknown>;

type LooseWrites = Partial<Record<TableName, SyncRecord[]>>;

function recordsOf(data: BackupData, table: TableName): SyncRecord[] {
  return ((data as unknown as Record<string, SyncRecord[]>)[table] ?? []) as SyncRecord[];
}

function addWrite(bucket: LooseWrites, table: TableName, record: SyncRecord): void {
  const list = bucket[table];
  if (list) list.push(record);
  else bucket[table] = [record];
}

function addDelete(bucket: TableDeletes, table: TableName, id: string): void {
  const list = bucket[table];
  if (list) list.push(id);
  else bucket[table] = [id];
}

function countData(data: BackupData): Partial<Record<TableName, number>> {
  const counts: Partial<Record<TableName, number>> = {};
  for (const table of TABLES) {
    counts[table] = recordsOf(data, table).length;
  }
  return counts;
}

function totalData(data: BackupData): number {
  return TABLES.reduce((total, table) => total + recordsOf(data, table).length, 0);
}

function isRemoteEmpty(remote: RemoteSnapshot): boolean {
  return (
    DATA_TABLE_NAMES.every((table) => recordsOf(remote.data, table).length === 0) &&
    recordsOf(remote.data, "settings").length === 0
  );
}

function mergeSettingsFor(
  local: AppSettings,
  remote: AppSettings | null,
  winner: "local" | "remote",
): AppSettings {
  const base = winner === "remote" && remote ? remote : local;
  return {
    ...base,
    id: local.id || "app",
    // Device-local choices are never overwritten by another device.
    storageMode: local.storageMode,
    lastSyncedAt: local.lastSyncedAt,
    createdAt: local.createdAt,
    schemaVersion: local.schemaVersion,
  };
}

function isSystemTable(table: TableName): boolean {
  return table === "categories" || table === "paymentMethods";
}

export function planMerge(local: BackupData, remote: RemoteSnapshot, options: SyncOptions): MergePlan {
  const warnings = [...remote.warnings];
  const conflicts: SyncConflict[] = [];
  const tombstones: RemoteTombstone[] = [];
  const localWrites: LooseWrites = {};
  const remoteWrites: LooseWrites = {};
  const localDeletes: TableDeletes = {};
  const remoteDeletes: TableDeletes = {};
  const finalData: BackupData = { ...EMPTY_DATA };

  const localSettings = local.settings[0] ?? defaultSettings();
  const remoteSettings = remote.data.settings[0] ?? null;
  const lastSyncedAt = options.lastSyncedAt;
  const now = nowISO();
  const tombstoneMap = new Map(
    remote.tombstones.map((tombstone) => [`${tombstone.table}:${tombstone.id}`, tombstone]),
  );

  let localOnly = 0;
  let remoteOnly = 0;
  let remoteWins = 0;
  let localWins = 0;
  let localDeletions = 0;
  let remoteDeletions = 0;

  if (options.strategy === "push-local") {
    finalData.settings = [mergeSettingsFor(localSettings, remoteSettings, "local")];
    for (const table of DATA_TABLE_NAMES) {
      const localRecords = recordsOf(local, table);
      const remoteRecords = recordsOf(remote.data, table);
      (finalData as unknown as Record<string, unknown[]>)[table] = localRecords.map((record) => ({ ...record }));
      localRecords.forEach((record) => addWrite(remoteWrites, table, record));
      const localIds = new Set(localRecords.map((record) => record.id));
      remoteRecords
        .filter((record) => !localIds.has(record.id))
        .forEach((record) => addDelete(remoteDeletes, table, record.id));
    }
    if (localSettings) addWrite(remoteWrites, "settings", localSettings as unknown as SyncRecord);

    const preview: SyncPreview = {
      local: countData(local),
      remote: countData(remote.data),
      merged: countData(finalData),
      localOnly: totalData(local),
      remoteOnly: 0,
      remoteWins: 0,
      localWins: totalData(remote.data),
      localDeletions: 0,
      remoteDeletions: totalData(remote.data),
      conflicts,
      warnings: [...warnings, "This replaces the spreadsheet's budgIT data with this device's data."],
      remoteIsEmpty: isRemoteEmpty(remote),
      spreadsheetTitle: remote.title,
    };

    return {
      strategy: options.strategy,
      data: finalData,
      localWrites: localWrites as TableWrites,
      localDeletes,
      remoteWrites: remoteWrites as TableWrites,
      remoteDeletes,
      tombstones,
      conflicts,
      warnings: preview.warnings,
      preview,
    };
  }

  if (options.strategy === "pull-remote") {
    finalData.settings = remoteSettings
      ? [mergeSettingsFor(localSettings, remoteSettings, "remote")]
      : [localSettings];
    for (const table of DATA_TABLE_NAMES) {
      (finalData as unknown as Record<string, unknown[]>)[table] = recordsOf(remote.data, table).map((record) => ({
        ...record,
      }));
    }

    let localDeletionCount = 0;
    for (const table of TABLES) {
      const remoteIds = new Set(recordsOf(remote.data, table).map((record) => record.id));
      for (const record of recordsOf(local, table)) {
        if (!remoteIds.has(record.id)) {
          addDelete(localDeletes, table, record.id);
          localDeletionCount += 1;
        }
      }
    }

    const preview: SyncPreview = {
      local: countData(local),
      remote: countData(remote.data),
      merged: countData(finalData),
      localOnly: 0,
      remoteOnly: totalData(remote.data),
      remoteWins: totalData(remote.data),
      localWins: 0,
      localDeletions: localDeletionCount,
      remoteDeletions: 0,
      conflicts,
      warnings: [...warnings, "This replaces this device's data with the spreadsheet's data."],
      remoteIsEmpty: isRemoteEmpty(remote),
      spreadsheetTitle: remote.title,
    };

    return {
      strategy: options.strategy,
      data: finalData,
      localWrites: localWrites as TableWrites,
      localDeletes,
      remoteWrites: remoteWrites as TableWrites,
      remoteDeletes,
      tombstones,
      conflicts,
      warnings: preview.warnings,
      preview,
    };
  }

  /* ------------------------------- merge -------------------------------- */

  for (const table of DATA_TABLE_NAMES) {
    const localMap = new Map(recordsOf(local, table).map((record) => [record.id, record]));
    const remoteMap = new Map(recordsOf(remote.data, table).map((record) => [record.id, record]));
    const finalMap = new Map(localMap);

    for (const localRecord of localMap.values()) {
      const key = `${table}:${localRecord.id}`;
      const tombstone = tombstoneMap.get(key);
      const remoteRecord = remoteMap.get(localRecord.id);

      if (tombstone) {
        const localAlive = localRecord.updatedAt > tombstone.deletedAt;
        const remoteAlive = Boolean(remoteRecord && remoteRecord.updatedAt > tombstone.deletedAt);

        // Neither copy outlived the deletion: erase both sides. This also
        // repairs a partially written previous sync where the tombstone was
        // saved but the remote data row was not removed.
        if (!localAlive && !remoteAlive) {
          finalMap.delete(localRecord.id);
          addDelete(localDeletes, table, localRecord.id);
          localDeletions += 1;
          if (remoteRecord) {
            addDelete(remoteDeletes, table, localRecord.id);
            remoteDeletions += 1;
          }
          continue;
        }

        // The spreadsheet holds a newer re-created record; bring it back here.
        if (!localAlive && remoteRecord) {
          finalMap.set(localRecord.id, remoteRecord);
          addWrite(localWrites, table, remoteRecord);
          remoteWins += 1;
          continue;
        }

        // The local copy was edited after the deletion, so the tombstone is
        // stale. If the spreadsheet no longer has the row, push the edit back.
        if (localAlive && !remoteRecord) {
          addWrite(remoteWrites, table, localRecord);
          localWins += 1;
          continue;
        }
      }

      if (!remoteRecord) {
        // Present locally, absent remotely. If it existed at the last sync it
        // was deleted in the spreadsheet; otherwise it is a new local record.
        if (lastSyncedAt && localRecord.updatedAt <= lastSyncedAt) {
          finalMap.delete(localRecord.id);
          addDelete(localDeletes, table, localRecord.id);
          localDeletions += 1;
        } else {
          localOnly += 1;
          addWrite(remoteWrites, table, localRecord);
        }
        continue;
      }

      if (recordsEqualAny(table, localRecord, remoteRecord)) continue;

      const bothSystem = isSystemTable(table) && Boolean(localRecord.isSystem) && Boolean(remoteRecord.isSystem);
      let winner: "local" | "remote";
      if (options.firstConnect && bothSystem) {
        winner = "remote";
      } else if (remoteRecord.updatedAt === localRecord.updatedAt) {
        winner = "remote";
      } else if (remoteRecord.updatedAt > localRecord.updatedAt) {
        winner = "remote";
      } else {
        winner = "local";
      }

      const bothChanged =
        Boolean(lastSyncedAt) &&
        localRecord.updatedAt > (lastSyncedAt as string) &&
        remoteRecord.updatedAt > (lastSyncedAt as string);

      if (bothChanged) {
        conflicts.push({
          table,
          id: localRecord.id,
          label: recordLabel(table, localRecord),
          localUpdatedAt: localRecord.updatedAt,
          remoteUpdatedAt: remoteRecord.updatedAt,
          resolution: winner,
        });
      }

      if (winner === "remote") {
        finalMap.set(localRecord.id, remoteRecord);
        addWrite(localWrites, table, remoteRecord);
        remoteWins += 1;
      } else {
        addWrite(remoteWrites, table, localRecord);
        localWins += 1;
      }
    }

    for (const remoteRecord of remoteMap.values()) {
      const key = `${table}:${remoteRecord.id}`;
      if (localMap.has(remoteRecord.id)) continue;

      const tombstone = tombstoneMap.get(key);
      if (tombstone) {
        if (remoteRecord.updatedAt <= tombstone.deletedAt) {
          // The remote row is older than the tombstone. Remove it and keep the
          // tombstone so every device converges on the deletion.
          addDelete(remoteDeletes, table, remoteRecord.id);
          remoteDeletions += 1;
        } else {
          // Re-created in the spreadsheet after the deletion; resurrect it here.
          finalMap.set(remoteRecord.id, remoteRecord);
          addWrite(localWrites, table, remoteRecord);
          remoteOnly += 1;
        }
        continue;
      }

      if (lastSyncedAt && remoteRecord.updatedAt <= lastSyncedAt) {
        // It existed remotely at the last sync but is gone locally: a local
        // deletion. Mark it so every device removes it safely.
        addDelete(remoteDeletes, table, remoteRecord.id);
        tombstones.push({ table, id: remoteRecord.id, deletedAt: now });
        remoteDeletions += 1;
      } else {
        finalMap.set(remoteRecord.id, remoteRecord);
        addWrite(localWrites, table, remoteRecord);
        remoteOnly += 1;
      }
    }

    (finalData as unknown as Record<string, unknown[]>)[table] = Array.from(finalMap.values());
  }

  /* ----------------------------- settings -------------------------------- */

  let settingsWinner: "local" | "remote" = "local";
  if (remoteSettings) {
    if (options.firstConnect) settingsWinner = "remote";
    else if (remoteSettings.updatedAt > localSettings.updatedAt) settingsWinner = "remote";
    else if (remoteSettings.updatedAt === localSettings.updatedAt && !settingsContentEqual(localSettings, remoteSettings)) {
      settingsWinner = "remote";
    }
  }

  const mergedSettings = mergeSettingsFor(localSettings, remoteSettings, settingsWinner);
  finalData.settings = [mergedSettings];

  if (remoteSettings && !settingsContentEqual(mergedSettings, localSettings)) {
    addWrite(localWrites, "settings", mergedSettings as unknown as SyncRecord);
  }
  if (remoteSettings && !settingsContentEqual(mergedSettings, remoteSettings)) {
    addWrite(remoteWrites, "settings", mergedSettings as unknown as SyncRecord);
  } else if (!remoteSettings) {
    addWrite(remoteWrites, "settings", mergedSettings as unknown as SyncRecord);
  }

  if (remoteSettings && !settingsContentEqual(localSettings, remoteSettings)) {
    const bothChanged =
      Boolean(lastSyncedAt) &&
      localSettings.updatedAt > (lastSyncedAt as string) &&
      remoteSettings.updatedAt > (lastSyncedAt as string);
    if (bothChanged) {
      conflicts.push({
        table: "settings",
        id: "app",
        label: "Settings",
        localUpdatedAt: localSettings.updatedAt,
        remoteUpdatedAt: remoteSettings.updatedAt,
        resolution: settingsWinner,
      });
    }
    if (settingsWinner === "remote") remoteWins += 1;
    else localWins += 1;
  }

  const preview: SyncPreview = {
    local: countData(local),
    remote: countData(remote.data),
    merged: countData(finalData),
    localOnly,
    remoteOnly,
    remoteWins,
    localWins,
    localDeletions,
    remoteDeletions,
    conflicts,
    warnings,
    remoteIsEmpty: isRemoteEmpty(remote),
    spreadsheetTitle: remote.title,
  };

  return {
    strategy: options.strategy,
    data: finalData,
    localWrites: localWrites as TableWrites,
    localDeletes,
    remoteWrites: remoteWrites as TableWrites,
    remoteDeletes,
    tombstones,
    conflicts,
    warnings,
    preview,
  };
}
