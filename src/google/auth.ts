/**
 * Google Identity Services — OAuth 2.0 token model.
 *
 * This is a browser-only, backend-free flow:
 *  - no client secret,
 *  - no redirect URI,
 *  - the access token is held in memory and never written to storage,
 *  - access tokens last about an hour; the app silently re-requests one when
 *    the user returns and falls back to an explicit "Connect" button.
 *
 * The token model is the right fit for a static app: it is free, Google
 * recommends it for browser apps, and no refresh token has to be protected.
 */

import { GIS_SCRIPT, GOOGLE_CLIENT_ID, GOOGLE_SCOPES, isGoogleConfigured } from "./config";
import { AuthRequiredError, GoogleError } from "./errors";
import type { TokenInfo } from "./types";

let cachedToken: TokenInfo | null = null;
let loadPromise: Promise<void> | null = null;

export function isGisLoaded(): boolean {
  return typeof window !== "undefined" && Boolean(window.google?.accounts?.oauth2);
}

export function hasValidToken(): boolean {
  return cachedToken !== null && cachedToken.expiresAt > Date.now() + 60_000;
}

export function invalidateToken(): void {
  cachedToken = null;
}

/** Load the GIS script once. Safe to call repeatedly. */
export function loadGis(): Promise<void> {
  if (isGisLoaded()) return Promise.resolve();
  if (loadPromise) return loadPromise;
  if (!isGoogleConfigured()) {
    return Promise.reject(
      new GoogleError(
        "not_configured",
        "Google Sheets is not configured. Add VITE_GOOGLE_CLIENT_ID to your environment.",
      ),
    );
  }

  loadPromise = new Promise<void>((resolve, reject) => {
    if (typeof document === "undefined") {
      reject(new GoogleError("unavailable", "Google sign-in is not available in this environment."));
      return;
    }

    const existing = document.querySelector<HTMLScriptElement>(`script[src="${GIS_SCRIPT}"]`);
    const script = existing ?? document.createElement("script");

    const cleanup = () => {
      script.removeEventListener("load", onLoad);
      script.removeEventListener("error", onError);
    };
    const onLoad = () => {
      cleanup();
      if (isGisLoaded()) resolve();
      else reject(new GoogleError("unavailable", "Google sign-in loaded but is unavailable in this browser."));
    };
    const onError = () => {
      cleanup();
      reject(
        new GoogleError(
          "unavailable",
          "Could not load Google sign-in. Check your connection or content blocker and try again.",
        ),
      );
    };

    script.addEventListener("load", onLoad, { once: true });
    script.addEventListener("error", onError, { once: true });

    if (!existing) {
      script.src = GIS_SCRIPT;
      script.async = true;
      script.defer = true;
      document.head.appendChild(script);
    }
  }).catch((error: unknown) => {
    loadPromise = null;
    throw error;
  });

  return loadPromise;
}

function mapTokenError(type: string, description?: string): GoogleError {
  switch (type) {
    case "popup_closed":
      return new GoogleError("popup_closed", "Google sign-in was closed before it finished.");
    case "access_denied":
      return new GoogleError(
        "access_denied",
        "Google access was denied. budgIT needs permission to create or open its own spreadsheet.",
      );
    case "interaction_required":
    case "immediate_failed":
      return new AuthRequiredError("Google sign-in is required. Click Connect to continue.");
    case "invalid_client":
    case "origin_mismatch":
    case "redirect_uri_mismatch":
      return new GoogleError(
        "not_configured",
        "This Google OAuth client is not configured for this site. Add this app's origin in Google Cloud Console.",
      );
    default:
      return new GoogleError(
        "unknown",
        description?.trim() || "Google sign-in failed. Please try again.",
      );
  }
}

/** Requests a token. Must be called while the GIS script is loaded. */
function requestToken(prompt: string): Promise<TokenInfo> {
  return new Promise<TokenInfo>((resolve, reject) => {
    if (!isGisLoaded()) {
      reject(
        new GoogleError(
          "not_loaded",
          "Google sign-in is still loading. Give it a moment and try again.",
        ),
      );
      return;
    }

    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      fn();
    };
    const timer = window.setTimeout(() => {
      finish(() => reject(new AuthRequiredError("Google sign-in timed out. Please try again.")));
    }, 180_000);

    try {
      const client = window.google!.accounts!.oauth2.initTokenClient({
        client_id: GOOGLE_CLIENT_ID,
        scope: GOOGLE_SCOPES,
        callback: (response) => {
          if (response.error) {
            finish(() => reject(mapTokenError(response.error!, response.error_description)));
            return;
          }
          if (!response.access_token) {
            finish(() => reject(new GoogleError("unknown", "Google did not return an access token.")));
            return;
          }
          cachedToken = {
            accessToken: response.access_token,
            expiresAt: Date.now() + Math.max(60, response.expires_in || 3600) * 1000,
            scope: response.scope || GOOGLE_SCOPES,
          };
          finish(() => resolve(cachedToken!));
        },
        error_callback: (error) => {
          finish(() => reject(mapTokenError(error.type, error.message)));
        },
      });
      client.requestAccessToken({ prompt });
    } catch (error) {
      finish(() => reject(error));
    }
  });
}

/**
 * Explicit sign-in. The UI must preload GIS and call this from a click so the
 * browser keeps the user gesture and does not block the account popup.
 */
export async function requestInteractiveToken(): Promise<TokenInfo> {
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
  return requestToken("select_account");
}

/**
 * Silent token request used for background sync and 401 recovery. If Google
 * needs interaction (expired consent, different account, popup blocker), the
 * caller gets an AuthRequiredError and the UI asks the user to reconnect.
 */
export async function getAccessTokenSilently(): Promise<string> {
  if (hasValidToken()) return cachedToken!.accessToken;
  if (!isGoogleConfigured()) {
    throw new GoogleError(
      "not_configured",
      "Google Sheets is not configured. Add VITE_GOOGLE_CLIENT_ID to your environment.",
    );
  }

  if (!isGisLoaded()) {
    try {
      await loadGis();
    } catch (error) {
      if (error instanceof GoogleError) throw error;
      throw new GoogleError("unavailable", "Could not load Google sign-in. Check your connection.");
    }
  }

  try {
    const token = await requestToken("");
    return token.accessToken;
  } catch (error) {
    invalidateToken();
    if (error instanceof GoogleError && (error.code === "not_configured" || error.code === "unavailable")) {
      throw error;
    }
    throw new AuthRequiredError("Google sign-in has expired. Click Reconnect to continue syncing.");
  }
}

/** Best-effort revocation when the user disconnects. */
export async function revokeAccess(): Promise<void> {
  const token = cachedToken;
  invalidateToken();
  if (!token || !isGisLoaded()) return;
  await new Promise<void>((resolve) => {
    try {
      window.google!.accounts!.oauth2.revoke(token.accessToken, () => resolve());
    } catch {
      resolve();
    }
  });
}
