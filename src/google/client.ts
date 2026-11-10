/**
 * Minimal Google Sheets + Drive REST client.
 *
 * Only the endpoints budgIT needs are implemented. Every request is authenticated
 * with an in-memory access token, uses `RAW` value input (so user text is never
 * interpreted as a formula), and retries transient failures with backoff.
 */

import { DRIVE_API, SHEETS_API, USERINFO_API } from "./config";
import { AuthRequiredError, GoogleError, SheetsSchemaError } from "./errors";
import { invalidateToken } from "./auth";
import type {
  DriveSpreadsheet,
  GoogleAccount,
  SheetsTransport,
  SpreadsheetInfo,
  SpreadsheetRef,
  ValueRange,
} from "./types";

interface ApiErrorBody {
  error?: {
    message?: string;
    status?: string;
    errors?: { reason?: string; message?: string }[];
  };
}

const MAX_RETRIES = 3;
const MAX_BACKOFF_MS = 8_000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function safeMessage(text: string): string {
  return text
    .replace(/access_token=[^&\s]+/gi, "access_token=[redacted]")
    .replace(/Bearer\s+[A-Za-z0-9._-]+/g, "Bearer [redacted]")
    .slice(0, 300);
}

async function readErrorBody(response: Response): Promise<ApiErrorBody> {
  try {
    return (await response.json()) as ApiErrorBody;
  } catch {
    return {};
  }
}

export function mapHttpError(status: number, body: ApiErrorBody): GoogleError {
  const reason = body.error?.errors?.[0]?.reason ?? body.error?.status ?? "";
  const message = safeMessage(body.error?.message ?? "");

  if (status === 401) {
    return new AuthRequiredError("Google sign-in has expired. Click Reconnect to continue syncing.");
  }
  if (status === 403) {
    if (
      /rateLimitExceeded|userRateLimitExceeded|quotaExceeded/i.test(reason) ||
      /quota|rate limit/i.test(message)
    ) {
      return new GoogleError(
        "rate_limited",
        "Google's free API quota was reached. Try again in a minute.",
        { retryable: true, status },
      );
    }
    return new GoogleError(
      "permission_denied",
      "Google denied access to this spreadsheet. Reconnect and choose it again.",
      { status },
    );
  }
  if (status === 404) {
    return new GoogleError(
      "spreadsheet_missing",
      "The spreadsheet was not found. It may have been deleted or access was removed.",
      { status },
    );
  }
  if (status === 429) {
    return new GoogleError(
      "rate_limited",
      "Google's free API quota was reached. Try again in a minute.",
      { retryable: true, status },
    );
  }
  if (status >= 500) {
    return new GoogleError(
      "unavailable",
      "Google is temporarily unavailable. Your local data is safe; sync will retry.",
      { retryable: true, status },
    );
  }
  if (status === 400 && /parse range|unable to parse/i.test(message)) {
    return new SheetsSchemaError(
      "A worksheet is missing or was renamed. Restore it or choose another spreadsheet.",
    );
  }
  return new GoogleError("unknown", message || "Google rejected the request.", { status });
}

async function apiFetch<T>(
  url: string,
  init: RequestInit,
  getToken: () => Promise<string>,
): Promise<T> {
  let retries = MAX_RETRIES;
  let authRetried = false;

  for (;;) {
    const token = await getToken();
    let response: Response;
    try {
      response = await fetch(url, {
        ...init,
        cache: "no-store",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          ...(init.headers ?? {}),
          Authorization: `Bearer ${token}`,
        },
      });
    } catch {
      if (retries > 0) {
        retries -= 1;
        await sleep(Math.min(MAX_BACKOFF_MS, 500 * 2 ** (MAX_RETRIES - retries)));
        continue;
      }
      throw new GoogleError(
        "unavailable",
        "Could not reach Google. Check your connection — your local data is safe.",
        { retryable: true },
      );
    }

    if (response.ok) {
      if (response.status === 204) return undefined as T;
      return (await response.json()) as T;
    }

    if (response.status === 401 && !authRetried) {
      authRetried = true;
      invalidateToken();
      continue;
    }

    const body = await readErrorBody(response);
    const error = mapHttpError(response.status, body);

    if (error.retryable && retries > 0) {
      retries -= 1;
      const retryAfter = Number(response.headers.get("retry-after"));
      const delay = Number.isFinite(retryAfter) && retryAfter > 0
        ? Math.min(MAX_BACKOFF_MS, retryAfter * 1000)
        : Math.min(MAX_BACKOFF_MS, 500 * 2 ** (MAX_RETRIES - retries));
      await sleep(delay);
      continue;
    }

    throw error;
  }
}

function sheetRange(title: string): string {
  return `'${title.replace(/'/g, "''")}'`;
}

function parseSpreadsheetInfo(id: string, raw: {
  spreadsheetId?: string;
  properties?: { title?: string };
  sheets?: { properties?: { sheetId?: number; title?: string; gridProperties?: { rowCount?: number; columnCount?: number } } }[];
}): SpreadsheetInfo {
  const title = raw.properties?.title ?? "Untitled spreadsheet";
  return {
    id: raw.spreadsheetId ?? id,
    name: title,
    url: `https://docs.google.com/spreadsheets/d/${raw.spreadsheetId ?? id}/edit`,
    sheets: (raw.sheets ?? []).map((sheet) => ({
      title: sheet.properties?.title ?? "",
      sheetId: sheet.properties?.sheetId ?? 0,
      rowCount: sheet.properties?.gridProperties?.rowCount,
      columnCount: sheet.properties?.gridProperties?.columnCount,
    })),
  };
}

export function createGoogleTransport(getToken: () => Promise<string>): SheetsTransport {
  return {
    async getUserInfo(): Promise<GoogleAccount> {
      const raw = await apiFetch<{ email?: string; name?: string }>(USERINFO_API, { method: "GET" }, getToken);
      const email = raw.email?.trim() || "Google account";
      return { email, name: raw.name?.trim() || email };
    },

    async listSpreadsheets(): Promise<DriveSpreadsheet[]> {
      const params = new URLSearchParams({
        q: "mimeType='application/vnd.google-apps.spreadsheet' and trashed=false",
        fields: "files(id,name,modifiedTime,webViewLink)",
        orderBy: "modifiedTime desc",
        pageSize: "100",
        spaces: "drive",
      });
      const raw = await apiFetch<{ files?: DriveSpreadsheet[] }>(
        `${DRIVE_API}?${params.toString()}`,
        { method: "GET" },
        getToken,
      );
      return raw.files ?? [];
    },

    async createSpreadsheet(title: string, sheetTitles: readonly string[]): Promise<SpreadsheetRef> {
      const body = {
        properties: {
          title,
          locale: "en_IN",
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Kolkata",
        },
        sheets: sheetTitles.map((sheetTitle) => ({ properties: { title: sheetTitle } })),
      };
      const raw = await apiFetch<{
        spreadsheetId: string;
        spreadsheetUrl?: string;
        properties?: { title?: string };
      }>(SHEETS_API, { method: "POST", body: JSON.stringify(body) }, getToken);
      return {
        id: raw.spreadsheetId,
        name: raw.properties?.title ?? title,
        url: raw.spreadsheetUrl ?? `https://docs.google.com/spreadsheets/d/${raw.spreadsheetId}/edit`,
      };
    },

    async getSpreadsheet(id: string): Promise<SpreadsheetInfo> {
      const fields = "spreadsheetId,properties.title,sheets.properties(sheetId,title,gridProperties(rowCount,columnCount))";
      const raw = await apiFetch<Parameters<typeof parseSpreadsheetInfo>[1]>(
        `${SHEETS_API}/${encodeURIComponent(id)}?fields=${encodeURIComponent(fields)}`,
        { method: "GET" },
        getToken,
      );
      return parseSpreadsheetInfo(id, raw);
    },

    async batchGetValues(id: string, ranges: string[]): Promise<ValueRange[]> {
      if (ranges.length === 0) return [];
      const params = new URLSearchParams();
      for (const range of ranges) params.append("ranges", range);
      params.set("majorDimension", "ROWS");
      params.set("valueRenderOption", "UNFORMATTED_VALUE");
      const raw = await apiFetch<{ valueRanges?: ValueRange[] }>(
        `${SHEETS_API}/${encodeURIComponent(id)}/values:batchGet?${params.toString()}`,
        { method: "GET" },
        getToken,
      );
      return raw.valueRanges ?? [];
    },

    async batchUpdateValues(id: string, data: ValueRange[]): Promise<void> {
      if (data.length === 0) return;
      await apiFetch<unknown>(
        `${SHEETS_API}/${encodeURIComponent(id)}/values:batchUpdate`,
        {
          method: "POST",
          body: JSON.stringify({ valueInputOption: "RAW", data }),
        },
        getToken,
      );
    },

    async batchClearValues(id: string, ranges: string[]): Promise<void> {
      if (ranges.length === 0) return;
      await apiFetch<unknown>(
        `${SHEETS_API}/${encodeURIComponent(id)}/values:batchClear`,
        {
          method: "POST",
          body: JSON.stringify({ ranges }),
        },
        getToken,
      );
    },

    async batchUpdateSpreadsheet(id: string, requests: unknown[]): Promise<void> {
      if (requests.length === 0) return;
      await apiFetch<unknown>(
        `${SHEETS_API}/${encodeURIComponent(id)}:batchUpdate`,
        {
          method: "POST",
          body: JSON.stringify({ requests }),
        },
        getToken,
      );
    },
  };
}

export { sheetRange };
