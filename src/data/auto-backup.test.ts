import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearAll } from "./backup";
import { db } from "./db";
import {
  dismissBackupReminder,
  getBackupReminder,
  readAutoBackupConfig,
  readAutoBackupState,
  runAutoBackup,
  writeAutoBackupConfig,
} from "./auto-backup";
import { SCHEMA_VERSION, type Transaction } from "@/domain/types";
import { LAST_BACKUP_KEY, clearPrefs, writePref } from "@/lib/prefs";

const { downloadTextMock } = vi.hoisted(() => ({ downloadTextMock: vi.fn() }));
vi.mock("@/lib/download", () => ({ downloadText: downloadTextMock }));

const NOW = "2026-01-01T00:00:00.000Z";

function makeTransaction(): Transaction {
  return {
    id: "tx_1",
    date: "2026-01-05",
    description: "Coffee",
    amount: 120,
    type: "expense",
    categoryId: "cat_food",
    subcategoryId: null,
    paymentMethodId: "pm_cash",
    tags: [],
    notes: null,
    recurringId: null,
    source: "manual",
    dedupeHash: null,
    createdAt: NOW,
    updatedAt: NOW,
    schemaVersion: SCHEMA_VERSION,
  };
}

beforeEach(async () => {
  await clearAll();
  clearPrefs();
  downloadTextMock.mockClear();
});

describe("automatic backup configuration", () => {
  it("starts disabled with a safe interval and the download fallback", () => {
    const config = readAutoBackupConfig();
    expect(config.enabled).toBe(false);
    expect(config.intervalHours).toBe(24);
    expect(config.destination).toBe("download");
  });

  it("persists valid settings and normalises unknown intervals", () => {
    writeAutoBackupConfig({ enabled: true, intervalHours: 6 });
    expect(readAutoBackupConfig()).toMatchObject({ enabled: true, intervalHours: 6 });

    writeAutoBackupConfig({ intervalHours: 5 });
    expect(readAutoBackupConfig().intervalHours).toBe(24);
  });

  it("reads empty stored values as null", () => {
    const state = readAutoBackupState();
    expect(state.lastAt).toBeNull();
    expect(state.lastError).toBeNull();
    expect(state.lastDigest).toBeNull();
  });
});

describe("manual backup through the download fallback", () => {
  it("writes a backup and skips an unchanged second attempt", async () => {
    await db.transactions.put(makeTransaction());

    const first = await runAutoBackup({ reason: "manual" });
    expect(first.status).toBe("success");
    expect(first.filename).toMatch(/^budgit-auto-\d{4}-\d{2}-\d{2}\.json$/);
    expect(downloadTextMock).toHaveBeenCalledTimes(1);

    const second = await runAutoBackup({ reason: "manual" });
    expect(second.status).toBe("skipped");
    expect(second.message).toMatch(/unchanged/i);
    expect(downloadTextMock).toHaveBeenCalledTimes(1);
  });

  it("does not run scheduled backups while disabled", async () => {
    const result = await runAutoBackup({ reason: "periodic" });
    expect(result.status).toBe("skipped");
    expect(result.message).toMatch(/turned off/i);
    expect(downloadTextMock).not.toHaveBeenCalled();
  });
});

describe("backup reminders", () => {
  it("reminds when there is data and no backup, then respects a dismissal", () => {
    expect(getBackupReminder(false)).toBeNull();
    expect(getBackupReminder(true)?.message).toMatch(/not created a backup/i);

    dismissBackupReminder();
    expect(getBackupReminder(true)).toBeNull();
  });

  it("only reminds after a week without a backup", () => {
    writePref(LAST_BACKUP_KEY, new Date().toISOString());
    expect(getBackupReminder(true)).toBeNull();

    writePref(LAST_BACKUP_KEY, new Date(Date.now() - 10 * 86_400_000).toISOString());
    const reminder = getBackupReminder(true);
    expect(reminder?.days).toBeGreaterThanOrEqual(10);
    expect(reminder?.message).toMatch(/10 days/i);
  });
});
