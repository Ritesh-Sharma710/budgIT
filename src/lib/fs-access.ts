/**
 * Small wrapper around the File System Access API.
 *
 * Only Chromium-based browsers implement folder access. Everything here is
 * feature-detected, and callers always provide a normal download fallback. The
 * chosen directory handle is stored in a tiny separate IndexedDB database so
 * the financial database schema never changes.
 */

export type BackupPermissionMode = "read" | "readwrite";

export interface WritableFileStreamLike {
  write(data: string | BufferSource | Blob): Promise<void>;
  close(): Promise<void>;
  abort?(): Promise<void>;
}

export interface FileHandleLike {
  createWritable(): Promise<WritableFileStreamLike>;
  move?(name: string): Promise<void>;
}

export interface DirectoryHandleLike {
  readonly name: string;
  readonly kind: "directory";
  queryPermission?(descriptor?: { mode?: BackupPermissionMode }): Promise<PermissionState>;
  requestPermission?(descriptor?: { mode?: BackupPermissionMode }): Promise<PermissionState>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<FileHandleLike>;
  removeEntry?(name: string): Promise<void>;
}

interface DirectoryPickerWindow {
  showDirectoryPicker?: (options?: {
    id?: string;
    mode?: BackupPermissionMode;
    startIn?: string;
  }) => Promise<DirectoryHandleLike>;
}

const DB_NAME = "budgit-settings";
const DB_VERSION = 1;
const STORE = "handles";
const FOLDER_KEY = "autoBackupFolder";

let settingsDbPromise: Promise<IDBDatabase> | null = null;

function openSettingsDb(): Promise<IDBDatabase> {
  if (typeof indexedDB === "undefined") {
    return Promise.reject(new Error("IndexedDB is not available, so the folder cannot be remembered."));
  }
  if (!settingsDbPromise) {
    settingsDbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains(STORE)) database.createObjectStore(STORE);
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () =>
        reject(request.error ?? new Error("Could not open the backup settings database."));
    });
  }
  return settingsDbPromise;
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () =>
      reject(transaction.error ?? new Error("The backup settings transaction failed."));
    transaction.onabort = () =>
      reject(transaction.error ?? new Error("The backup settings transaction was aborted."));
  });
}

export function isFileSystemAccessSupported(): boolean {
  if (typeof window === "undefined") return false;
  return typeof (window as unknown as DirectoryPickerWindow).showDirectoryPicker === "function";
}

export async function pickBackupDirectory(): Promise<DirectoryHandleLike | null> {
  const picker = (window as unknown as DirectoryPickerWindow).showDirectoryPicker;
  if (!picker) {
    throw new Error(
      "Folder access is not supported in this browser. Download the backup file instead.",
    );
  }
  try {
    return await picker({ id: "budgit-backups", mode: "readwrite", startIn: "documents" });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") return null;
    throw new Error(
      error instanceof Error
        ? error.message
        : "The folder could not be opened. Download the backup file instead.",
    );
  }
}

export async function ensureDirectoryPermission(
  handle: DirectoryHandleLike,
  request = false,
): Promise<boolean> {
  const descriptor = { mode: "readwrite" as const };
  try {
    if (handle.queryPermission) {
      const state = await handle.queryPermission(descriptor);
      if (state === "granted") return true;
      if (state === "denied" && !request) return false;
    }
    if (request && handle.requestPermission) {
      return (await handle.requestPermission(descriptor)) === "granted";
    }
    return false;
  } catch {
    return false;
  }
}

/** Persist a directory handle (structured-cloneable) for future sessions. */
export async function saveBackupDirectory(handle: DirectoryHandleLike): Promise<void> {
  const database = await openSettingsDb();
  const transaction = database.transaction(STORE, "readwrite");
  transaction.objectStore(STORE).put(handle, FOLDER_KEY);
  await transactionDone(transaction);
}

export async function loadBackupDirectory(): Promise<DirectoryHandleLike | null> {
  try {
    const database = await openSettingsDb();
    const transaction = database.transaction(STORE, "readonly");
    const request = transaction.objectStore(STORE).get(FOLDER_KEY);
    const value = await new Promise<unknown>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () =>
        reject(request.error ?? new Error("Could not read the saved backup folder."));
    });
    await transactionDone(transaction);
    if (value && typeof value === "object" && "getFileHandle" in value) {
      return value as DirectoryHandleLike;
    }
    return null;
  } catch {
    return null;
  }
}

export async function forgetBackupDirectory(): Promise<void> {
  try {
    const database = await openSettingsDb();
    const transaction = database.transaction(STORE, "readwrite");
    transaction.objectStore(STORE).delete(FOLDER_KEY);
    await transactionDone(transaction);
  } catch {
    // The setting is best-effort; the app still works without it.
  }
}

async function removeEntryIfPresent(
  handle: DirectoryHandleLike,
  name: string,
): Promise<void> {
  if (!handle.removeEntry) return;
  try {
    await handle.removeEntry(name);
  } catch {
    // Ignore cleanup failures.
  }
}

/**
 * Write text to a file in the chosen directory. A temporary file is used first
 * where the browser supports moving it, so an interrupted write does not leave
 * a half-written backup under the final name.
 */
export async function writeTextToDirectory(
  handle: DirectoryHandleLike,
  filename: string,
  content: string,
): Promise<void> {
  const tempName = `${filename}.part`;
  let writable: WritableFileStreamLike | null = null;
  let wroteTemp = false;

  try {
    const tempHandle = await handle.getFileHandle(tempName, { create: true });
    writable = await tempHandle.createWritable();
    await writable.write(content);
    await writable.close();
    writable = null;
    wroteTemp = true;

    if (typeof tempHandle.move === "function") {
      await tempHandle.move(filename);
      return;
    }
  } catch (error) {
    try {
      await writable?.abort?.();
    } catch {
      // Ignore abort failures.
    }
    await removeEntryIfPresent(handle, tempName);
    throw new Error(
      error instanceof Error
        ? `Could not write the backup: ${error.message}`
        : "Could not write the backup file.",
    );
  }

  // Browsers without FileSystemFileHandle.move: write the final file directly.
  try {
    const finalHandle = await handle.getFileHandle(filename, { create: true });
    const finalWritable = await finalHandle.createWritable();
    await finalWritable.write(content);
    await finalWritable.close();
  } catch (error) {
    await removeEntryIfPresent(handle, filename);
    throw new Error(
      error instanceof Error
        ? `Could not write the backup: ${error.message}`
        : "Could not write the backup file.",
    );
  } finally {
    if (wroteTemp) await removeEntryIfPresent(handle, tempName);
  }
}
