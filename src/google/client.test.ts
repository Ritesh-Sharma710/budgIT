import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createGoogleTransport, mapHttpError } from "./client";
import { AuthRequiredError } from "./errors";
import type { ValueRange } from "./types";

function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(headers),
    json: async () => body,
  } as unknown as Response;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("mapHttpError", () => {
  it("maps authentication, permission and missing-sheet failures", () => {
    expect(mapHttpError(401, {})).toBeInstanceOf(AuthRequiredError);
    expect(mapHttpError(403, { error: { errors: [{ reason: "rateLimitExceeded" }] } })).toMatchObject({
      code: "rate_limited",
      retryable: true,
    });
    expect(mapHttpError(403, {})).toMatchObject({ code: "permission_denied" });
    expect(mapHttpError(404, {})).toMatchObject({ code: "spreadsheet_missing" });
    expect(mapHttpError(500, {})).toMatchObject({ code: "unavailable", retryable: true });
  });

  it("redacts token-like text from error messages", () => {
    const error = mapHttpError(400, { error: { message: "Bad Bearer abc.def.ghi" } });
    expect(error.message).toContain("[redacted]");
    expect(error.message).not.toContain("abc.def.ghi");
  });
});

describe("Google transport retries", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  it("retries a transient 500 with backoff", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(500, { error: { message: "temporary" } }))
      .mockResolvedValueOnce(
        jsonResponse(200, { valueRanges: [{ range: "A1:A1", values: [["ok"]] }] }),
      );
    vi.stubGlobal("fetch", fetchMock);

    const transport = createGoogleTransport(async () => "test-token");
    const promise = transport.batchGetValues("sheet_1", ["A1:A1"]);
    await vi.runAllTimersAsync();
    const result = await promise;

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect((result[0] as ValueRange).values).toEqual([["ok"]]);
    const headers = fetchMock.mock.calls[0][1]?.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer test-token");
  });

  it("honours Retry-After for rate limiting", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(429, {}, { "retry-after": "1" }))
      .mockResolvedValueOnce(jsonResponse(200, { valueRanges: [] }));
    vi.stubGlobal("fetch", fetchMock);

    const transport = createGoogleTransport(async () => "test-token");
    const promise = transport.batchGetValues("sheet_1", ["A1:A1"]);
    await vi.runAllTimersAsync();
    await promise;

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("refreshes the token once after a 401", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(401, {}))
      .mockResolvedValueOnce(jsonResponse(200, { valueRanges: [] }));
    vi.stubGlobal("fetch", fetchMock);

    const transport = createGoogleTransport(async () => "test-token");
    const promise = transport.batchGetValues("sheet_1", ["A1:A1"]);
    await vi.runAllTimersAsync();
    await promise;

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not loop forever when the refreshed token is also rejected", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(401, {}))
      .mockResolvedValueOnce(jsonResponse(401, {}));
    vi.stubGlobal("fetch", fetchMock);

    const transport = createGoogleTransport(async () => "test-token");
    const promise = transport.batchGetValues("sheet_1", ["A1:A1"]);
    const assertion = expect(promise).rejects.toBeInstanceOf(AuthRequiredError);
    await vi.runAllTimersAsync();

    await assertion;
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
