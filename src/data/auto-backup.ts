/**
 * Automatic local backups.
 *
 * Backups are written to a folder the user explicitly chooses (File System
 * Access API) or downloaded as a normal file. Nothing is uploaded and no
 * password is ever stored: automatic backups are plain JSON, while manual
 * backups can optionally be encrypted with a password supplied at that moment.
 *
 * Configuration and status live in localStorage because they are not
 * financial data and must not change the Dexie schema.
 */

import Dexie from "dexie";
import {
  computeBackupDigest,
  countsByTable,
  exportAll,
  serializeBackup,
  type BackupPayload,
} from "./backup";
import {
  encryptBackup,
  serializeEncryptedBackup,
} from "./backup-crypto";
import {
  ensureDirectoryPermission,
  forgetBackupDirectory,
  isFileSystemAccessSupported,
  loadBackupDirectory,
  pickBackupDirectory,
  saveBackupDirectory,
  writeTextToDirectory,
  type DirectoryHandleLike,
} from "@/lib/fs-access";
import { downloadText } from "@/lib/download";
import { nowISO, todayISO } from "@/lib/date";
import { LAST_BACKUP_KEY, readPref, writePref } from "@/lib/prefs";

export type AutoBackupDestination = "folder" | "download";
export type AutoBackupStatus = "success" | "failed" | "skipped" | "permission";

export interface AutoBackupConfig {
  enabled: boolean;
  intervalHours: number;
  destination: AutoBackupDestination;
}

export interface AutoBackupState {
  lastAt: string | null;
  lastStatus: AutoBackupStatus | null;
  lastError: string | null;
  lastDigest: string | null;
  lastFilename: string | null;
  folderName: string | null;
  dirtyAt: string | null;
}

export interface AutoBackupResult {
  status: AutoBackupStatus;
  message: string;
  at: string;
  filename?: string;
}

export const AUTO_BACKUP_INTERVALS = [6, 12, 24, 72, 168] as const;
export const BACKUP_STATUS_EVENT = "budgit:backup-status";
const CHANGE_DEBOUNCE_MS = 2 * 60_000;
const MIN_CHANGE_INTERVAL_MS = 5 * 60_000;
const PERIODIC_CHECK_MS = 60_000;
const REMINDER_AFTER_DAYS = 7;

const KEYS = {
  enabled: "autoBackup.enabled",
  intervalHours: "autoBackup.intervalHours",
  destination: "autoBackup.destination",
  lastAt: "autoBackup.lastAt",
  lastStatus: "autoBackup.lastStatus",
  lastError: "autoBackup.lastError",
  lastDigest: "autoBackup.lastDigest",
  lastFilename: "autoBackup.lastFilename",
  folderName: "autoBackup.folderName",
  dirtyAt: "autoBackup.dirtyAt",
  reminderDismissedAt: "backup.reminderDismissedAt",
} as const;

function notify(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(BACKUP_STATUS_EVENT));
}

function readNumber(key: string, fallback: number): number {
  const raw = readPref(key);
  if (raw === null) return fallback;
  const value = Number(raw);
  return Number.isFinite(value) ? value : fallback;
}

function readStatus(): AutoBackupStatus | null {
  const raw = readPref(KEYS.lastStatus);
  if (raw === "success" || raw === "failed" || raw === "skipped" || raw === "permission") {
    return raw;
  }
  return null;
}

export function readAutoBackupConfig(): AutoBackupConfig {
  const interval = readNumber(KEYS.intervalHours, 24);
  const destination = !isFileSystemAccessSupported()
    ? "download"
    : readPref(KEYS.destination) === "download"
      ? "download"
      : "folder";
  return {
    enabled: readPref(KEYS.enabled) === "true",
    intervalHours: (AUTO_BACKUP_INTERVALS as readonly number[]).includes(interval) ? interval : 24,
    destination,
  };
}

export function writeAutoBackupConfig(patch: Partial<AutoBackupConfig>): AutoBackupConfig {
  const next = { ...readAutoBackupConfig(), ...patch };
  writePref(KEYS.enabled, String(next.enabled));
  writePref(KEYS.intervalHours, String(next.intervalHours));
  writePref(KEYS.destination, next.destination);
  notify();
  return next;
}

function readString(key: string): string | null {
  const value = readPref(key);
  return value ? value : null;
}

export function readAutoBackupState(): AutoBackupState {
  return {
    lastAt: readString(KEYS.lastAt),
    lastStatus: readStatus(),
    lastError: readString(KEYS.lastError),
    lastDigest: readString(KEYS.lastDigest),
    lastFilename: readString(KEYS.lastFilename),
    folderName: readString(KEYS.folderName),
    dirtyAt: readString(KEYS.dirtyAt),
  };
}

function patchAutoBackupState(patch: Partial<AutoBackupState>): void {
  if (patch.lastAt !== undefined) {
    if (patch.lastAt === null) writePref(KEYS.lastAt, "");
    else writePref(KEYS.lastAt, patch.lastAt);
  }
  if (patch.lastStatus !== undefined) writePref(KEYS.lastStatus, patch.lastStatus ?? "");
  if (patch.lastError !== undefined) writePref(KEYS.lastError, patch.lastError ?? "");
  if (patch.lastDigest !== undefined) writePref(KEYS.lastDigest, patch.lastDigest ?? "");
  if (patch.lastFilename !== undefined) writePref(KEYS.lastFilename, patch.lastFilename ?? "");
  if (patch.folderName !== undefined) writePref(KEYS.folderName, patch.folderName ?? "");
  if (patch.dirtyAt !== undefined) writePref(KEYS.dirtyAt, patch.dirtyAt ?? "");
  notify();
}

function setSuccess(payload: BackupPayload, filename: string, at: string): void {
  patchAutoBackupState({
    lastAt: at,
    lastStatus: "success",
    lastError: null,
    lastDigest: computeBackupDigest({
      schemaVersion: payload.schemaVersion,
      data: payload.data,
    }),
    lastFilename: filename,
    dirtyAt: null,
  });
  writePref(LAST_BACKUP_KEY, at);
}

function setFailure(status: AutoBackupStatus, message: string): AutoBackupResult {
  const at = nowISO();
  patchAutoBackupState({ lastStatus: status, lastError: message });
  return { status, message, at };
}

/** Tell the UI that backup-relevant data changed; a debounced backup follows. */
export function markBackupDataChanged(): void {
  writePref(KEYS.dirtyAt, nowISO());
  scheduleChangeBackup();
}

let changeTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleChangeBackup(): void {
  if (!readAutoBackupConfig().enabled) return;
  if (changeTimer) clearTimeout(changeTimer);
  changeTimer = setTimeout(() => {
    changeTimer = null;
    void runAutoBackup({ reason: "change" });
  }, CHANGE_DEBOUNCE_MS);
}

function autoFilename(encrypted: boolean): string {
  return encrypted
    ? `budgit-auto-${todayISO()}.encrypted.json`
    : `budgit-auto-${todayISO()}.json`;
}

function manualFilename(encrypted: boolean): string {
  return encrypted
    ? `budgit-backup-${todayISO()}.encrypted.json`
    : `budgit-backup-${todayISO()}.json`;
}

async function writeFolderBackup(
  handle: DirectoryHandleLike,
  filename: string,
  content: string,
): Promise<void> {
  const granted = await ensureDirectoryPermission(handle, false);
  if (!granted) {
    throw new Error(
      "The backup folder needs permission again. Reconnect it from Settings, or download the backup file.",
    );
  }
  await writeTextToDirectory(handle, filename, content);
}

let running: Promise<AutoBackupResult> | null = null;

export function runAutoBackup(options: {
  reason?: "change" | "periodic" | "manual";
  force?: boolean;
} = {}): Promise<AutoBackupResult> {
  if (running) {
    return Promise.resolve({
      status: "skipped",
      message: "A backup is already running.",
      at: nowISO(),
    });
  }
  running = executeAutoBackup(options).finally(() => {
    running = null;
  });
  return running;
}

async function executeAutoBackup(options: {
  reason?: "change" | "periodic" | "manual";
  force?: boolean;
}): Promise<AutoBackupResult> {
  const reason = options.reason ?? "periodic";
  const config = readAutoBackupConfig();
  const state = readAutoBackupState();

  if (!config.enabled && reason !== "manual") {
    return {
      status: "skipped",
      message: "Automatic backups are turned off.",
      at: nowISO(),
    };
  }

  if (!options.force && reason === "change" && state.lastAt) {
    const elapsed = Date.now() - Date.parse(state.lastAt);
    if (Number.isFinite(elapsed) && elapsed < MIN_CHANGE_INTERVAL_MS) {
      return {
        status: "skipped",
        message: "A backup was written recently; waiting before writing another.",
        at: nowISO(),
      };
    }
  }

  if (!options.force && reason === "periodic" && state.lastAt) {
    const elapsed = Date.now() - Date.parse(state.lastAt);
    if (Number.isFinite(elapsed) && elapsed < config.intervalHours * 3_600_000) {
      return {
        status: "skipped",
        message: "The automatic backup interval has not elapsed yet.",
        at: nowISO(),
      };
    }
  }

  if (!options.force && reason === "periodic" && state.lastDigest && !state.dirtyAt) {
    return {
      status: "skipped",
      message: "No data has changed since the last backup.",
      at: nowISO(),
    };
  }

  let payload: BackupPayload;
  try {
    payload = await exportAll();
  } catch (error) {
    return setFailure(
      "failed",
      error instanceof Error ? error.message : "Could not read the local data for backup.",
    );
  }

  const digest = computeBackupDigest({
    schemaVersion: payload.schemaVersion,
    data: payload.data,
  });

  if (!options.force && state.lastDigest === digest) {
    patchAutoBackupState({ lastStatus: "skipped", lastError: null, dirtyAt: null });
    return {
      status: "skipped",
      message: "The data is unchanged since the last backup.",
      at: nowISO(),
    };
  }

  const filename = autoFilename(false);
  try {
    if (config.destination === "folder") {
      if (!isFileSystemAccessSupported()) {
        return setFailure(
          "permission",
          "Folder access is not supported in this browser. Use Create backup to download a file.",
        );
      }
      const handle = await loadBackupDirectory();
      if (!handle) {
        return setFailure(
          "permission",
          "No backup folder is connected. Choose a folder in Settings, or download a backup.",
        );
      }
      await writeFolderBackup(handle, filename, serializeBackup(payload));
      patchAutoBackupState({ folderName: handle.name });
    } else {
      downloadText(serializeBackup(payload), filename, "application/json;charset=utf-8");
    }
  } catch (error) {
    return setFailure(
      "failed",
      error instanceof Error ? error.message : "The automatic backup could not be written.",
    );
  }

  const at = nowISO();
  setSuccess(payload, filename, at);
  return {
    status: "success",
    message:
      config.destination === "folder"
        ? `Backup saved to the connected folder as ${filename}.`
        : `Backup downloaded as ${filename}.`,
    at,
    filename,
  };
}

export interface CreateBackupOptions {
  destination: AutoBackupDestination;
  encryption?: { password: string } | null;
}

/** Manual backup used by the Create Backup action. */
export async function createBackupFile(
  options: CreateBackupOptions,
): Promise<AutoBackupResult> {
  let payload: BackupPayload;
  try {
    payload = await exportAll();
  } catch (error) {
    return setFailure(
      "failed",
      error instanceof Error ? error.message : "Could not read the local data for backup.",
    );
  }

  const encrypted = Boolean(options.encryption);
  const filename = manualFilename(encrypted);
  let content: string;
  let mimeType = "application/json;charset=utf-8";

  try {
    if (options.encryption) {
      const envelope = await encryptBackup(payload, options.encryption.password);
      content = serializeEncryptedBackup(envelope);
      mimeType = "application/json;charset=utf-8";
    } else {
      content = serializeBackup(payload);
    }
  } catch (error) {
    return setFailure(
      "failed",
      error instanceof Error ? error.message : "The backup could not be prepared.",
    );
  }

  try {
    if (options.destination === "folder") {
      if (!isFileSystemAccessSupported()) {
        throw new Error(
          "Folder access is not supported in this browser. Choose Download instead.",
        );
      }
      let handle = await loadBackupDirectory();
      if (!handle) {
        handle = await pickBackupDirectory();
        if (!handle) throw new Error("No folder was selected. Nothing was written.");
        await saveBackupDirectory(handle);
      }
      const granted = await ensureDirectoryPermission(handle, true);
      if (!granted) {
        throw new Error(
          "Permission to write to the backup folder was not granted. Choose Download instead.",
        );
      }
      await writeTextToDirectory(handle, filename, content);
      patchAutoBackupState({ folderName: handle.name });
    } else {
      downloadText(content, filename, mimeType);
    }
  } catch (error) {
    return setFailure(
      "failed",
      error instanceof Error ? error.message : "The backup could not be written.",
    );
  }

  const at = nowISO();
  setSuccess(payload, filename, at);
  return {
    status: "success",
    message:
      options.destination === "folder"
        ? `Backup saved to the connected folder as ${filename}.`
        : `Backup downloaded as ${filename}.`,
    at,
    filename,
  };
}

/** Ask the user for a folder and remember it for future automatic backups. */
export async function chooseBackupFolder(): Promise<DirectoryHandleLike | null> {
  const handle = await pickBackupDirectory();
  if (!handle) return null;
  const granted = await ensureDirectoryPermission(handle, true);
  if (!granted) {
    throw new Error("Write permission to that folder was not granted.");
  }
  await saveBackupDirectory(handle);
  patchAutoBackupState({ folderName: handle.name });
  return handle;
}

export async function forgetBackupFolder(): Promise<void> {
  await forgetBackupDirectory();
  patchAutoBackupState({ folderName: null });
}

export function getConnectedFolderName(): string | null {
  return readPref(KEYS.folderName) || null;
}

export interface BackupReminder {
  message: string;
  days: number | null;
}

export function getBackupReminder(hasData: boolean): BackupReminder | null {
  if (!hasData) return null;
  const dismissed = readPref(KEYS.reminderDismissedAt);
  if (dismissed) {
    const elapsed = Date.now() - Date.parse(dismissed);
    if (Number.isFinite(elapsed) && elapsed < 86_400_000) return null;
  }

  const last = readPref(LAST_BACKUP_KEY);
  if (!last) {
    return {
      message: "You have not created a backup yet. Create one now so your records survive a browser reset.",
      days: null,
    };
  }
  const elapsed = Date.now() - Date.parse(last);
  if (!Number.isFinite(elapsed)) return null;
  const days = Math.floor(elapsed / 86_400_000);
  if (days < REMINDER_AFTER_DAYS) return null;
  return {
    message: `Your last backup was ${days} day${days === 1 ? "" : "s"} ago. Create a fresh backup to protect recent changes.`,
    days,
  };
}

export function dismissBackupReminder(): void {
  writePref(KEYS.reminderDismissedAt, nowISO());
  notify();
}

let watcherStarted = false;
let watcherInterval: ReturnType<typeof setInterval> | null = null;
let initialTimer: ReturnType<typeof setTimeout> | null = null;

const onStorageMutated = () => markBackupDataChanged();
const onFocus = () => {
  void runAutoBackup({ reason: "periodic" });
};
const onVisibilityChange = () => {
  if (document.visibilityState === "visible") void runAutoBackup({ reason: "periodic" });
};

export function startAutoBackupWatcher(): () => void {
  if (typeof window === "undefined") return () => {};
  if (watcherStarted) return stopAutoBackupWatcher;
  watcherStarted = true;

  Dexie.on("storagemutated", onStorageMutated);
  window.addEventListener("focus", onFocus);
  document.addEventListener("visibilitychange", onVisibilityChange);
  watcherInterval = setInterval(() => {
    void runAutoBackup({ reason: "periodic" });
  }, PERIODIC_CHECK_MS);
  initialTimer = setTimeout(() => {
    void runAutoBackup({ reason: "periodic" });
  }, 15_000);

  return stopAutoBackupWatcher;
}

export function stopAutoBackupWatcher(): void {
  if (!watcherStarted) return;
  watcherStarted = false;
  Dexie.on.storagemutated.unsubscribe(onStorageMutated);
  window.removeEventListener("focus", onFocus);
  document.removeEventListener("visibilitychange", onVisibilityChange);
  if (watcherInterval) {
    clearInterval(watcherInterval);
    watcherInterval = null;
  }
  if (initialTimer) {
    clearTimeout(initialTimer);
    initialTimer = null;
  }
  if (changeTimer) {
    clearTimeout(changeTimer);
    changeTimer = null;
  }
}

/** Whether at least one financial record exists, used for reminder copy. */
export async function hasFinancialData(): Promise<boolean> {
  const counts = await countsByTable();
  return Object.values(counts).some((count) => (count ?? 0) > 0);
}
