/**
 * Typed Google integration errors. Messages are safe to show in the UI: they
 * never include access tokens, refresh tokens or raw API payloads.
 */

export type GoogleErrorCode =
  | "not_configured"
  | "not_loaded"
  | "interaction_required"
  | "access_denied"
  | "popup_closed"
  | "expired"
  | "spreadsheet_missing"
  | "permission_denied"
  | "rate_limited"
  | "unavailable"
  | "schema"
  | "concurrent_sync"
  | "unknown";

export class GoogleError extends Error {
  readonly code: GoogleErrorCode;
  readonly retryable: boolean;
  readonly status?: number;

  constructor(code: GoogleErrorCode, message: string, options: { retryable?: boolean; status?: number } = {}) {
    super(message);
    this.name = "GoogleError";
    this.code = code;
    this.retryable = options.retryable ?? false;
    this.status = options.status;
  }
}

export class AuthRequiredError extends GoogleError {
  constructor(message = "Google sign-in is required to sync.") {
    super("interaction_required", message, { retryable: false });
    this.name = "AuthRequiredError";
  }
}

export class SheetsSchemaError extends GoogleError {
  constructor(message: string) {
    super("schema", message, { retryable: false });
    this.name = "SheetsSchemaError";
  }
}

export class ConcurrentSyncError extends GoogleError {
  constructor() {
    super(
      "concurrent_sync",
      "The spreadsheet changed while this sync was being prepared. It will be retried.",
      { retryable: true },
    );
    this.name = "ConcurrentSyncError";
  }
}

export function friendlyGoogleError(error: unknown): string {
  if (error instanceof GoogleError) return error.message;
  if (error instanceof Error) {
    if (error.name === "TypeError" || /network|fetch/i.test(error.message)) {
      return "Could not reach Google. Check your connection — your local data is safe.";
    }
    return error.message;
  }
  return "Google Sheets sync failed. Your local data is safe.";
}
