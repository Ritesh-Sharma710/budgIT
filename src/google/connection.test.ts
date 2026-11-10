import { beforeEach, describe, expect, it } from "vitest";
import {
  clearConnection,
  isConnected,
  makeConnectionInfo,
  parseSpreadsheetId,
  readConnection,
  writeConnection,
} from "./connection";
import { CONNECTION_PREF_KEY } from "./config";

beforeEach(() => {
  window.localStorage.clear();
});

describe("parseSpreadsheetId", () => {
  it("accepts raw spreadsheet IDs", () => {
    expect(parseSpreadsheetId("1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789")).toBe(
      "1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789",
    );
  });

  it("extracts the ID from any Sheets URL", () => {
    expect(
      parseSpreadsheetId("https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789/edit#gid=0"),
    ).toBe("1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789");
    expect(
      parseSpreadsheetId("https://docs.google.com/spreadsheets/d/abc-DEF_123/edit?usp=sharing"),
    ).toBe("abc-DEF_123");
  });

  it("rejects empty or obviously invalid input", () => {
    expect(parseSpreadsheetId("")).toBeNull();
    expect(parseSpreadsheetId("   ")).toBeNull();
    expect(parseSpreadsheetId("not a spreadsheet")).toBeNull();
  });
});

describe("connection metadata", () => {
  it("round-trips the non-sensitive connection details", () => {
    const info = makeConnectionInfo({
      spreadsheetId: "1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789",
      spreadsheetName: "budgIT — Personal Finance",
      accountEmail: "user@example.com",
      accountName: "Test User",
    });

    writeConnection(info);

    expect(isConnected()).toBe(true);
    expect(readConnection()).toEqual(info);
    expect(info.spreadsheetUrl).toBe(
      "https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789/edit",
    );
  });

  it("falls back to the email when no profile name is available", () => {
    const info = makeConnectionInfo({
      spreadsheetId: "1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789",
      spreadsheetName: "Sheet",
      accountEmail: "user@example.com",
      accountName: "",
    });
    expect(info.accountName).toBe("user@example.com");
  });

  it("never persists a token", () => {
    writeConnection(
      makeConnectionInfo({
        spreadsheetId: "1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789",
        spreadsheetName: "Sheet",
        accountEmail: "user@example.com",
        accountName: "Test User",
      }),
    );

    const raw = window.localStorage.getItem(`budgit:${CONNECTION_PREF_KEY}`) ?? "";
    expect(raw).not.toMatch(/access_token|accessToken|refresh_token|Bearer/i);
    expect(JSON.parse(raw)).not.toHaveProperty("accessToken");
  });

  it("ignores corrupted stored values and clears cleanly", () => {
    window.localStorage.setItem(`budgit:${CONNECTION_PREF_KEY}`, "{not json");
    expect(readConnection()).toBeNull();
    expect(isConnected()).toBe(false);

    writeConnection(
      makeConnectionInfo({
        spreadsheetId: "1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789",
        spreadsheetName: "Sheet",
        accountEmail: "user@example.com",
        accountName: "Test User",
      }),
    );
    clearConnection();
    expect(readConnection()).toBeNull();
  });
});
