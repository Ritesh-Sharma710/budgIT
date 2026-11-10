/**
 * Google integration configuration.
 *
 * Everything here is intentionally public: an OAuth *client ID* and an API key
 * are not secrets. There is no client secret and no backend — the app uses the
 * Google Identity Services token model, which is free and designed for browser
 * apps. The access token is kept in memory only.
 */

export const GOOGLE_CLIENT_ID = (import.meta.env.VITE_GOOGLE_CLIENT_ID ?? "").trim();
export const GOOGLE_API_KEY = (import.meta.env.VITE_GOOGLE_API_KEY ?? "").trim();

/**
 * `drive.file` is deliberately narrow: the app can only see and edit
 * spreadsheets it created (or that the user picked in the Google Picker).
 * The profile scopes are used only to show which account is connected.
 */
export const GOOGLE_SCOPES = [
  "openid",
  "email",
  "profile",
  "https://www.googleapis.com/auth/drive.file",
].join(" ");

export const SHEETS_API = "https://sheets.googleapis.com/v4/spreadsheets";
export const DRIVE_API = "https://www.googleapis.com/drive/v3/files";
export const USERINFO_API = "https://www.googleapis.com/oauth2/v3/userinfo";
export const GIS_SCRIPT = "https://accounts.google.com/gsi/client";
export const PICKER_SCRIPT = "https://apis.google.com/js/api.js";

export const SHEETS_SCHEMA_VERSION = 1;
export const GOOGLE_APP_NAME = "budgIT";

export const DEFAULT_SPREADSHEET_TITLE = "budgIT — Personal Finance";

/** Names of the worksheets that make up a budgIT spreadsheet. */
export const SHEET_TITLES = {
  transactions: "Transactions",
  categories: "Categories",
  paymentMethods: "Payment Methods",
  budgets: "Monthly Budgets",
  categoryBudgets: "Category Budgets",
  goals: "Savings Goals",
  goalContributions: "Goal Contributions",
  recurring: "Recurring Rules",
  settings: "Settings",
  readme: "README",
  meta: "_Meta",
  deleted: "_Deleted",
} as const;

/** Worksheets that contain user records (everything except metadata/README). */
export const DATA_SHEET_TITLES = [
  SHEET_TITLES.categories,
  SHEET_TITLES.paymentMethods,
  SHEET_TITLES.transactions,
  SHEET_TITLES.budgets,
  SHEET_TITLES.categoryBudgets,
  SHEET_TITLES.goals,
  SHEET_TITLES.goalContributions,
  SHEET_TITLES.recurring,
  SHEET_TITLES.settings,
] as const;

/** Tabs created when a new spreadsheet is set up. */
export const ALL_SHEET_TITLES = [
  SHEET_TITLES.readme,
  ...DATA_SHEET_TITLES,
  SHEET_TITLES.meta,
  SHEET_TITLES.deleted,
] as const;

export const README_ROWS = [
  ["budgIT — Personal Finance"],
  ["This spreadsheet is managed by the budgIT web app."],
  [""],
  ["How it works"],
  ["• Add, edit and delete records in the app, not by hand."],
  ["• Every record has a stable ID, so rows can move without breaking links."],
  ["• Each tab below stores one kind of record."],
  ["• _Meta holds the schema version and sync revision."],
  ["• _Deleted holds deletion markers so other devices can remove records safely."],
  [""],
  ["Please do not rename, reorder or insert columns in the managed sheets."],
  ["Extra columns added after the managed ones are left untouched."],
  [""],
  ["Your data belongs to you. Export a JSON backup from the app at any time."],
] as const;

/** localStorage key for non-sensitive connection metadata (never a token). */
export const CONNECTION_PREF_KEY = "googleConnection";

export function isGoogleConfigured(): boolean {
  return GOOGLE_CLIENT_ID.length > 0;
}

export function isPickerConfigured(): boolean {
  return isGoogleConfigured() && GOOGLE_API_KEY.length > 0;
}

export function spreadsheetUrl(id: string): string {
  return `https://docs.google.com/spreadsheets/d/${id}/edit`;
}
