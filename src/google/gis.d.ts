/**
 * Minimal typings for the Google Identity Services browser SDK.
 * We only use the OAuth 2.0 token model — no redirects, no client secret.
 */

export {};

interface GoogleTokenResponse {
  access_token: string;
  expires_in: number;
  scope: string;
  token_type: string;
  error?: string;
  error_description?: string;
  error_uri?: string;
}

interface GoogleTokenError {
  type: string;
  message?: string;
}

interface GoogleTokenClient {
  requestAccessToken(overrideConfig?: { prompt?: string; login_hint?: string }): void;
}

interface GoogleOAuth2 {
  initTokenClient(config: {
    client_id: string;
    scope: string;
    callback: (response: GoogleTokenResponse) => void;
    error_callback?: (error: GoogleTokenError) => void;
  }): GoogleTokenClient;
  revoke(token: string, done?: () => void): void;
  hasGrantedAllScopes?(response: GoogleTokenResponse, ...scopes: string[]): boolean;
}

interface GoogleAccounts {
  oauth2: GoogleOAuth2;
}

declare global {
  interface Window {
    google?: {
      accounts?: GoogleAccounts;
    };
  }
}
