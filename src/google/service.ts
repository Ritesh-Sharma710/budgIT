/**
 * Google Sheets integration service.
 *
 * This is the only module the UI talks to. It owns the user-facing flow:
 * sign in → choose/create a spreadsheet → preview the first sync → connect,
 * then automatic background syncs after local edits.
 *
 * The access token never leaves memory. Only non-sensitive connection metadata
 * (spreadsheet id/name/url and the Google account label) is persisted.
 */

import Dexie from "dexie";
import { settingsRepo } from "@/data/repositories";
import {
  ALL_SHEET_TITLES,
  DEFAULT_SPREADSHEET_TITLE,
  isGoogleConfigured,
  spreadsheetUrl,
} from "./config";
import {
  AuthRequiredError,
  ConcurrentSyncError,
  GoogleError,
  friendlyGoogleError,
} from "./errors";
import { createGoogleTransport } from "./client";
import {
  clearConnection,
  makeConnectionInfo,
  parseSpreadsheetId,
  readConnection,
  writeConnection,
} from "./connection";
import {
  getAccessTokenSilently,
  hasValidToken,
  isGisLoaded,
  loadGis,
  requestInteractiveToken,
  revokeAccess,
} from "./auth";
import { dexieSyncStore } from "./local-store";
import {
  ensureSpreadsheetStructure,
  previewSync,
  syncNow,
} from "./sync";
import { useSyncStore } from "@/state/sync";
import type {
  ConnectionInfo,
  DriveSpreadsheet,
  GoogleAccount,
  MigrationPreview,
  SheetsTransport,
  SpreadsheetInfo,
  SpreadsheetRef,
  SyncResult,
  SyncStrategy,
} from "./types";

const SYNC_DEBOUNCE_MS = 1_500;
const SYNC_RETRY_DELAY_MS = 700;

export interface SignInResult {
  account: GoogleAccount;
  spreadsheets: DriveSpreadsheet[];
  /** Drive listing can fail while Sheets still works (e.g. Drive API disabled). */
  listError: string | null;
}

export interface MigrationOptions {
  spreadsheetId: string;
  spreadsheetName: string;
  account: GoogleAccount;
  strategy: SyncStrategy;
}

export interface MigrationResult {
  result: SyncResult;
  connection: ConnectionInfo;
}

/* -------------------------------------------------------------------------- */
/* Module state                                                                */
/* -------------------------------------------------------------------------- */

let watcherStarted = false;
let watcherGeneration = 0;
let gisLoadStarted = false;
let syncTimer: ReturnType<typeof setTimeout> | null = null;
let syncInFlight = false;
let syncQueued = false;
/** While applying remote data we must not schedule another sync. */
let suppressDepth = 0;

function transportWithFixedToken(token: string): SheetsTransport {
  return createGoogleTransport(async () => token);
}

function silentTransport(): SheetsTransport {
  return createGoogleTransport(() => getAccessTokenSilently());
}

function isOffline(): boolean {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

function isAuthError(error: unknown): boolean {
  return (
    error instanceof AuthRequiredError ||
    (error instanceof GoogleError && error.code === "interaction_required")
  );
}

async function withSuppressedNotifications<T>(fn: () => Promise<T>): Promise<T> {
  suppressDepth += 1;
  try {
    return await fn();
  } finally {
    suppressDepth -= 1;
  }
}

/**
 * Preload the Google Identity Services script. The Data page calls this on
 * mount so the Connect button can request a token directly from a click.
 */
export function preloadGoogle(): void {
  if (!isGoogleConfigured()) return;
  if (isGisLoaded()) {
    useSyncStore.getState().setGisReady(true);
    return;
  }
  if (gisLoadStarted) return;

  gisLoadStarted = true;
  void loadGis()
    .then(() => {
      useSyncStore.getState().setGisReady(true);
    })
    .catch(() => {
      gisLoadStarted = false;
      useSyncStore.getState().setGisReady(false);
    });
}

/**
 * Sign in and return the account plus the spreadsheets this app may access.
 * Must be called from a click: the Google account popup requires a user gesture.
 */
export async function signIn(): Promise<SignInResult> {
  if (!isGoogleConfigured()) {
    throw new GoogleError(
      "not_configured",
      "Google Sheets is not configured. Add VITE_GOOGLE_CLIENT_ID to your environment.",
    );
  }
  if (!isGisLoaded()) {
    throw new GoogleError(
      "not_loaded",
      "Google sign-in is still loading. Give it a moment and try again.",
    );
  }

  // Starts the token popup synchronously; do not await anything before this.
  const token = await requestInteractiveToken();
  const transport = transportWithFixedToken(token.accessToken);
  const account = await transport.getUserInfo();

  let spreadsheets: DriveSpreadsheet[] = [];
  let listError: string | null = null;
  try {
    spreadsheets = await transport.listSpreadsheets();
  } catch (error) {
    listError = friendlyGoogleError(error);
  }

  return { account, spreadsheets, listError };
}

/**
 * Refresh the Drive list. Called from a click, so an expired token can be
 * re-requested without a popup blocker.
 */
export async function refreshSpreadsheets(): Promise<DriveSpreadsheet[]> {
  const token = await tokenForAction();
  return transportWithFixedToken(token).listSpreadsheets();
}

/** Create a new spreadsheet with every budgIT worksheet and headers. */
export async function createSpreadsheet(title = DEFAULT_SPREADSHEET_TITLE): Promise<SpreadsheetRef> {
  const token = await tokenForAction();
  const transport = transportWithFixedToken(token);
  const ref = await transport.createSpreadsheet(title.trim() || DEFAULT_SPREADSHEET_TITLE, ALL_SHEET_TITLES);
  await ensureSpreadsheetStructure(transport, ref.id);
  return ref;
}

/** Resolve a pasted spreadsheet URL or raw ID. */
export async function inspectSpreadsheet(input: string): Promise<SpreadsheetInfo> {
  const id = parseSpreadsheetId(input);
  if (!id) {
    throw new GoogleError(
      "unknown",
      "Paste a valid Google Sheets URL or spreadsheet ID.",
    );
  }
  const token = await tokenForAction();
  return transportWithFixedToken(token).getSpreadsheet(id);
}

/**
 * Read-only migration preview. Counts exactly what would be pulled, pushed,
 * deleted or kept. Never writes to the spreadsheet or IndexedDB.
 */
export async function previewMigration(
  spreadsheetId: string,
  strategy: SyncStrategy,
): Promise<MigrationPreview> {
  const token = await tokenForAction();
  const transport = transportWithFixedToken(token);
  const spreadsheet = await transport.getSpreadsheet(spreadsheetId);

  const { remote, plan } = await previewSync(transport, spreadsheetId, dexieSyncStore, {
    strategy,
    lastSyncedAt: null,
    firstConnect: true,
  });

  return {
    spreadsheet,
    preview: plan.preview,
    remoteInitialized: remote.initialized,
  };
}

/**
 * Run the chosen migration strategy and persist the connection only after the
 * sync succeeds. A failed migration leaves the app in local mode.
 */
export async function completeMigration(options: MigrationOptions): Promise<MigrationResult> {
  if (syncInFlight) {
    throw new GoogleError("unknown", "A sync is already running. Wait a moment and try again.");
  }

  const token = await tokenForAction();

  const { result, connection } = await withSuppressedNotifications(async () => {
    const transport = transportWithFixedToken(token);
    const syncResult = await syncNow(transport, options.spreadsheetId, dexieSyncStore, {
      strategy: options.strategy,
      // A new connection starts with no previous sync baseline. This prevents
      // missing rows from being mistaken for deletions on first connect.
      lastSyncedAt: null,
      firstConnect: true,
    });

    const info = makeConnectionInfo({
      spreadsheetId: options.spreadsheetId,
      spreadsheetName: syncResult.preview.spreadsheetTitle || options.spreadsheetName,
      accountEmail: options.account.email,
      accountName: options.account.name,
    });
    writeConnection(info);
    await settingsRepo.patch({
      storageMode: "google-sheets",
      lastSyncedAt: syncResult.lastSyncedAt,
    });

    return { result: syncResult, connection: info };
  });

  if (syncTimer) {
    clearTimeout(syncTimer);
    syncTimer = null;
  }
  syncQueued = false;

  useSyncStore.getState().setConnection(connection);
  useSyncStore.getState().setSynced(result, result.preview.remote);
  return { result, connection };
}

/**
 * Manual sync. The first step is the token request so the Google popup keeps
 * the user gesture; all other work happens afterwards.
 */
export async function syncNowManual(): Promise<SyncResult | null> {
  const connection = readConnection();
  if (!connection) {
    throw new GoogleError("not_configured", "Connect Google Sheets before syncing.");
  }
  if (isOffline()) {
    throw new GoogleError(
      "unavailable",
      "You are offline. Your changes stay on this device and sync when you reconnect.",
    );
  }

  if (!hasValidToken()) {
    if (!isGisLoaded()) {
      throw new GoogleError(
        "not_loaded",
        "Google sign-in is still loading. Give it a moment and try again.",
      );
    }
    // Starts the popup synchronously, before any await.
    await requestInteractiveToken();
  }

  return executeSync({ manual: true });
}

/** Disconnect without deleting any records. */
export async function disconnect(options: { revoke?: boolean } = {}): Promise<void> {
  if (syncInFlight) {
    throw new GoogleError("unknown", "Wait for the current sync to finish, then disconnect.");
  }

  if (options.revoke !== false) {
    await revokeAccess();
  }

  await withSuppressedNotifications(async () => {
    clearConnection();
    await settingsRepo.patch({ storageMode: "local", lastSyncedAt: null });
  });

  if (syncTimer) {
    clearTimeout(syncTimer);
    syncTimer = null;
  }
  syncQueued = false;
  useSyncStore.getState().reset();
}

/** Called after the erase-everything flow. */
export function resetAfterErase(): void {
  if (syncTimer) {
    clearTimeout(syncTimer);
    syncTimer = null;
  }
  syncQueued = false;
  clearConnection();
  useSyncStore.getState().reset();
}

/* -------------------------------------------------------------------------- */
/* Background sync                                                             */
/* -------------------------------------------------------------------------- */

async function executeSync(options: { manual: boolean }): Promise<SyncResult | null> {
  if (syncInFlight) {
    if (options.manual) {
      throw new GoogleError("unknown", "A sync is already running. Give it a moment.");
    }
    syncQueued = true;
    return null;
  }

  syncInFlight = true;
  suppressDepth += 1;
  useSyncStore.getState().setStatus("syncing");

  try {
    const settings = await settingsRepo.get();
    if (settings.storageMode !== "google-sheets") {
      throw new GoogleError("not_configured", "Google Sheets storage is not active.");
    }

    const connection = readConnection();
    if (!connection) {
      throw new GoogleError("not_configured", "Connect Google Sheets before syncing.");
    }

    const transport = silentTransport();
    let result: SyncResult | null = null;

    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        result = await syncNow(transport, connection.spreadsheetId, dexieSyncStore, {
          strategy: "merge",
          lastSyncedAt: settings.lastSyncedAt ?? null,
          firstConnect: false,
        });
        break;
      } catch (error) {
        if (error instanceof ConcurrentSyncError && attempt === 0) continue;
        throw error;
      }
    }

    if (!result) throw new GoogleError("unknown", "Sync did not complete. Please try again.");

    const updated: ConnectionInfo = {
      ...connection,
      spreadsheetName: result.preview.spreadsheetTitle || connection.spreadsheetName,
      spreadsheetUrl: spreadsheetUrl(connection.spreadsheetId),
    };
    writeConnection(updated);
    useSyncStore.getState().setConnection(updated);
    useSyncStore.getState().setSynced(result, result.preview.remote);
    return result;
  } catch (error) {
    if (isAuthError(error)) {
      useSyncStore
        .getState()
        .setError("Google sign-in is required. Click Reconnect to continue syncing.");
    } else if (isOffline()) {
      useSyncStore.getState().setOffline();
    } else {
      useSyncStore.getState().setError(friendlyGoogleError(error));
    }

    if (options.manual) throw error;
    return null;
  } finally {
    syncInFlight = false;
    suppressDepth = Math.max(0, suppressDepth - 1);

    if (syncQueued) {
      syncQueued = false;
      if (!syncTimer) {
        syncTimer = setTimeout(() => {
          syncTimer = null;
          void autoSync();
        }, SYNC_RETRY_DELAY_MS);
      }
    }
  }
}

async function autoSync(): Promise<void> {
  if (syncInFlight) {
    syncQueued = true;
    return;
  }
  if (!isGoogleConfigured() || !readConnection()) return;

  const settings = await settingsRepo.get();
  if (settings.storageMode !== "google-sheets") return;
  if (isOffline()) {
    useSyncStore.getState().setOffline();
    return;
  }

  await executeSync({ manual: false });
}

function notifyLocalChange(): void {
  if (suppressDepth > 0) return;
  // Local-only users should not pay for a debounce timer on every write.
  if (!readConnection()) return;
  if (syncTimer) clearTimeout(syncTimer);
  syncTimer = setTimeout(() => {
    syncTimer = null;
    void autoSync();
  }, SYNC_DEBOUNCE_MS);
}

function handleOnline(): void {
  if (useSyncStore.getState().status === "offline") {
    useSyncStore.getState().setStatus("idle");
  }
  void autoSync();
}

function handleOffline(): void {
  useSyncStore.getState().setOffline();
}

/**
 * Start the background watcher. Dexie's `storagemutated` event fires after any
 * transaction, so every repository write (transactions, budgets, goals, …) is
 * covered without changing the repositories.
 */
export function startSyncWatcher(): () => void {
  if (watcherStarted) return stopSyncWatcher;
  watcherStarted = true;
  const generation = ++watcherGeneration;

  Dexie.on("storagemutated", notifyLocalChange);
  window.addEventListener("online", handleOnline);
  window.addEventListener("offline", handleOffline);

  void settingsRepo
    .get()
    .then((settings) => {
      if (!watcherStarted || generation !== watcherGeneration) return;

      useSyncStore.setState({ lastSyncedAt: settings.lastSyncedAt ?? null });
      const connection = readConnection();
      useSyncStore.getState().setConnection(connection);

      if (settings.storageMode !== "google-sheets") return;
      preloadGoogle();
      if (!connection) {
        useSyncStore
          .getState()
          .setStatus("not_connected", "Connect Google Sheets to resume syncing.");
        return;
      }
      void executeSync({ manual: false });
    })
    .catch(() => {
      // The Data page will show the setup state; a failed watcher must not
      // break the rest of the app.
    });

  return stopSyncWatcher;
}

export function stopSyncWatcher(): void {
  if (!watcherStarted) return;
  watcherStarted = false;
  watcherGeneration += 1;

  Dexie.on.storagemutated.unsubscribe(notifyLocalChange);
  window.removeEventListener("online", handleOnline);
  window.removeEventListener("offline", handleOffline);

  if (syncTimer) {
    clearTimeout(syncTimer);
    syncTimer = null;
  }
}

/**
 * Ensure a usable token for an explicit user action. When the cached token is
 * missing, the popup is requested before the first await.
 */
async function tokenForAction(): Promise<string> {
  if (hasValidToken()) {
    return getAccessTokenSilently();
  }
  if (!isGisLoaded()) {
    throw new GoogleError(
      "not_loaded",
      "Google sign-in is still loading. Give it a moment and try again.",
    );
  }
  const token = await requestInteractiveToken();
  return token.accessToken;
}
