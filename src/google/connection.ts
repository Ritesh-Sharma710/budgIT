/**
 * Non-sensitive connection metadata.
 *
 * Only the spreadsheet identity and the Google account label are persisted.
 * Access tokens are deliberately never written to localStorage, IndexedDB or
 * the URL. If the tab reloads, Google is asked for a fresh token silently.
 */

import { CONNECTION_PREF_KEY, spreadsheetUrl } from "./config";
import { readPref, removePref, writePref } from "@/lib/prefs";
import type { ConnectionInfo } from "./types";

function isConnectionInfo(value: unknown): value is ConnectionInfo {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.spreadsheetId === "string" &&
    record.spreadsheetId.length > 0 &&
    typeof record.spreadsheetName === "string" &&
    typeof record.spreadsheetUrl === "string" &&
    typeof record.accountEmail === "string" &&
    typeof record.accountName === "string" &&
    typeof record.connectedAt === "string"
  );
}

export function readConnection(): ConnectionInfo | null {
  const raw = readPref(CONNECTION_PREF_KEY);
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return isConnectionInfo(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function writeConnection(info: ConnectionInfo): void {
  writePref(CONNECTION_PREF_KEY, JSON.stringify(info));
}

export function clearConnection(): void {
  removePref(CONNECTION_PREF_KEY);
}

export function isConnected(): boolean {
  return readConnection() !== null;
}

/**
 * Accepts a raw spreadsheet ID or any Google Sheets URL and returns the ID.
 * URLs look like `https://docs.google.com/spreadsheets/d/<id>/edit#gid=0`.
 */
export function parseSpreadsheetId(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  const urlMatch = /\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/.exec(trimmed);
  if (urlMatch?.[1]) return urlMatch[1];

  // Raw IDs are long and contain only URL-safe characters.
  if (/^[a-zA-Z0-9-_]{20,}$/.test(trimmed)) return trimmed;
  return null;
}

export function makeConnectionInfo(input: {
  spreadsheetId: string;
  spreadsheetName: string;
  accountEmail: string;
  accountName: string;
}): ConnectionInfo {
  return {
    spreadsheetId: input.spreadsheetId,
    spreadsheetName: input.spreadsheetName,
    spreadsheetUrl: spreadsheetUrl(input.spreadsheetId),
    accountEmail: input.accountEmail,
    accountName: input.accountName || input.accountEmail,
    connectedAt: new Date().toISOString(),
  };
}
