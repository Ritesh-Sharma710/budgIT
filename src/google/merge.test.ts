import { describe, expect, it } from "vitest";
import { EMPTY_DATA, type BackupData } from "@/data/backup";
import { defaultSettings } from "@/data/defaults";
import type { AppSettings, Category, Transaction } from "@/domain/types";
import { SCHEMA_VERSION } from "@/domain/types";
import { planMerge } from "./merge";
import type { RemoteSnapshot, RemoteTombstone, SyncOptions } from "./types";

const NOW = "2026-01-01T00:00:00.000Z";

function makeTransaction(id: string, updatedAt: string, overrides: Partial<Transaction> = {}): Transaction {
  return {
    id,
    date: "2026-01-05",
    description: `Transaction ${id}`,
    amount: 100,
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
    updatedAt,
    schemaVersion: SCHEMA_VERSION,
    ...overrides,
  };
}

function makeCategory(id: string, name: string, updatedAt: string): Category {
  return {
    id,
    name,
    type: "expense",
    parentId: null,
    icon: "utensils",
    color: "#f97316",
    isSystem: true,
    archivedAt: null,
    order: 1,
    createdAt: NOW,
    updatedAt,
    schemaVersion: SCHEMA_VERSION,
  };
}

function localData(overrides: Partial<BackupData> = {}): BackupData {
  return {
    ...EMPTY_DATA,
    settings: [defaultSettings()],
    ...overrides,
  };
}

function remoteSnapshot(overrides: Partial<RemoteSnapshot> = {}): RemoteSnapshot {
  return {
    spreadsheetId: "sheet_1",
    title: "Test spreadsheet",
    initialized: true,
    schemaVersion: 1,
    revision: 1,
    lastSyncedAt: null,
    meta: {
      app: "budgIT",
      schemaVersion: 1,
      createdAt: NOW,
      revision: 1,
      lastSyncedAt: null,
    },
    data: { ...EMPTY_DATA },
    tombstones: [],
    sheetTitles: [],
    rowCounts: {},
    lastRow: {},
    rowNumbers: {},
    deletedLastRow: 0,
    warnings: [],
    ...overrides,
  };
}

function options(overrides: Partial<SyncOptions> = {}): SyncOptions {
  return { strategy: "merge", lastSyncedAt: null, firstConnect: false, ...overrides };
}

function tombstone(table: RemoteTombstone["table"], id: string, deletedAt: string): RemoteTombstone {
  return { table, id, deletedAt };
}

describe("planMerge / merge", () => {
  it("pulls remote-only records and pushes local-only records", () => {
    const local = localData({
      transactions: [makeTransaction("local", "2026-01-02T00:00:00.000Z")],
    });
    const remote = remoteSnapshot({
      data: {
        ...EMPTY_DATA,
        transactions: [makeTransaction("remote", "2026-01-01T00:00:00.000Z")],
      },
    });

    const plan = planMerge(local, remote, options());

    expect(plan.data.transactions.map((record) => record.id).sort()).toEqual(["local", "remote"]);
    expect(plan.preview.localOnly).toBe(1);
    expect(plan.preview.remoteOnly).toBe(1);
    expect(plan.conflicts).toEqual([]);
    expect(plan.remoteWrites.transactions?.map((record) => record.id)).toEqual(["local"]);
    expect(plan.localWrites.transactions?.map((record) => record.id)).toEqual(["remote"]);
    expect(plan.tombstones).toEqual([]);
  });

  it("keeps the newest edit, with the spreadsheet winning exact ties", () => {
    const localNewer = planMerge(
      localData({ transactions: [makeTransaction("t1", "2026-01-02T00:00:00.000Z")] }),
      remoteSnapshot({
        data: { ...EMPTY_DATA, transactions: [makeTransaction("t1", "2026-01-01T00:00:00.000Z")] },
      }),
      options(),
    );
    expect(localNewer.data.transactions[0].updatedAt).toBe("2026-01-02T00:00:00.000Z");
    expect(localNewer.remoteWrites.transactions).toHaveLength(1);
    expect(localNewer.preview.localWins).toBe(1);

    const remoteNewer = planMerge(
      localData({ transactions: [makeTransaction("t1", "2026-01-01T00:00:00.000Z")] }),
      remoteSnapshot({
        data: { ...EMPTY_DATA, transactions: [makeTransaction("t1", "2026-01-02T00:00:00.000Z")] },
      }),
      options(),
    );
    expect(remoteNewer.data.transactions[0].updatedAt).toBe("2026-01-02T00:00:00.000Z");
    expect(remoteNewer.localWrites.transactions).toHaveLength(1);
    expect(remoteNewer.preview.remoteWins).toBe(1);

    const tie = planMerge(
      localData({ transactions: [makeTransaction("t1", NOW)] }),
      remoteSnapshot({
        data: {
          ...EMPTY_DATA,
          transactions: [makeTransaction("t1", NOW, { description: "Remote edit" })],
        },
      }),
      options(),
    );
    expect(tie.localWrites.transactions).toHaveLength(1);
    expect(tie.preview.remoteWins).toBe(1);
  });

  it("reports genuine conflicts when both sides changed after the last sync", () => {
    const plan = planMerge(
      localData({ transactions: [makeTransaction("t1", "2026-01-01T13:00:00.000Z")] }),
      remoteSnapshot({
        data: { ...EMPTY_DATA, transactions: [makeTransaction("t1", "2026-01-01T14:00:00.000Z")] },
      }),
      options({ lastSyncedAt: "2026-01-01T12:00:00.000Z" }),
    );

    expect(plan.conflicts).toHaveLength(1);
    expect(plan.conflicts[0]).toMatchObject({
      table: "transactions",
      id: "t1",
      resolution: "remote",
    });
  });

  it("removes local records covered by a spreadsheet tombstone", () => {
    const plan = planMerge(
      localData({ transactions: [makeTransaction("t1", "2026-01-01T00:00:00.000Z")] }),
      remoteSnapshot({
        data: { ...EMPTY_DATA, transactions: [makeTransaction("t1", "2026-01-01T00:00:00.000Z")] },
        tombstones: [tombstone("transactions", "t1", "2026-01-02T00:00:00.000Z")],
      }),
      options(),
    );

    expect(plan.data.transactions).toEqual([]);
    expect(plan.localDeletes.transactions).toEqual(["t1"]);
    expect(plan.remoteDeletes.transactions).toEqual(["t1"]);
    expect(plan.preview.localDeletions).toBe(1);
    expect(plan.preview.remoteDeletions).toBe(1);
  });

  it("resurrects a spreadsheet record re-created after a tombstone", () => {
    const plan = planMerge(
      localData({ transactions: [makeTransaction("t1", "2026-01-01T00:00:00.000Z")] }),
      remoteSnapshot({
        data: {
          ...EMPTY_DATA,
          transactions: [
            makeTransaction("t1", "2026-01-03T00:00:00.000Z", { description: "Re-created" }),
          ],
        },
        tombstones: [tombstone("transactions", "t1", "2026-01-02T00:00:00.000Z")],
      }),
      options(),
    );

    expect(plan.data.transactions[0]).toMatchObject({ id: "t1", description: "Re-created" });
    expect(plan.localWrites.transactions?.map((record) => record.id)).toEqual(["t1"]);
    expect(plan.localDeletes.transactions).toBeUndefined();
    expect(plan.remoteDeletes.transactions).toBeUndefined();
  });

  it("resurrects a remote-only record newer than a tombstone", () => {
    const plan = planMerge(
      localData(),
      remoteSnapshot({
        data: {
          ...EMPTY_DATA,
          transactions: [makeTransaction("t1", "2026-01-03T00:00:00.000Z")],
        },
        tombstones: [tombstone("transactions", "t1", "2026-01-02T00:00:00.000Z")],
      }),
      options(),
    );

    expect(plan.data.transactions.map((record) => record.id)).toEqual(["t1"]);
    expect(plan.localWrites.transactions?.map((record) => record.id)).toEqual(["t1"]);
    expect(plan.remoteDeletes.transactions).toBeUndefined();
  });

  it("pushes a local edit made after a tombstone when the spreadsheet row is gone", () => {
    const plan = planMerge(
      localData({ transactions: [makeTransaction("t1", "2026-01-03T00:00:00.000Z")] }),
      remoteSnapshot({
        data: { ...EMPTY_DATA },
        tombstones: [tombstone("transactions", "t1", "2026-01-02T00:00:00.000Z")],
      }),
      options({ lastSyncedAt: "2026-01-04T00:00:00.000Z" }),
    );

    expect(plan.data.transactions.map((record) => record.id)).toEqual(["t1"]);
    expect(plan.remoteWrites.transactions?.map((record) => record.id)).toEqual(["t1"]);
    expect(plan.localDeletes.transactions).toBeUndefined();
  });

  it("keeps a local edit made after a tombstone", () => {
    const plan = planMerge(
      localData({ transactions: [makeTransaction("t1", "2026-01-03T00:00:00.000Z")] }),
      remoteSnapshot({
        data: { ...EMPTY_DATA, transactions: [makeTransaction("t1", "2026-01-01T00:00:00.000Z")] },
        tombstones: [tombstone("transactions", "t1", "2026-01-02T00:00:00.000Z")],
      }),
      options(),
    );

    expect(plan.data.transactions.map((record) => record.id)).toEqual(["t1"]);
    expect(plan.localDeletes.transactions).toBeUndefined();
  });

  it("turns a missing local record into a tombstone only when it existed at the last sync", () => {
    const deleted = planMerge(
      localData(),
      remoteSnapshot({
        data: { ...EMPTY_DATA, transactions: [makeTransaction("t1", "2026-01-01T00:00:00.000Z")] },
      }),
      options({ lastSyncedAt: "2026-01-02T00:00:00.000Z" }),
    );

    expect(deleted.data.transactions).toEqual([]);
    expect(deleted.remoteDeletes.transactions).toEqual(["t1"]);
    expect(deleted.tombstones).toEqual([
      { table: "transactions", id: "t1", deletedAt: expect.any(String) },
    ]);
    expect(deleted.preview.remoteDeletions).toBe(1);

    const changedElsewhere = planMerge(
      localData(),
      remoteSnapshot({
        data: { ...EMPTY_DATA, transactions: [makeTransaction("t1", "2026-01-03T00:00:00.000Z")] },
      }),
      options({ lastSyncedAt: "2026-01-02T00:00:00.000Z" }),
    );

    expect(changedElsewhere.data.transactions.map((record) => record.id)).toEqual(["t1"]);
    expect(changedElsewhere.preview.remoteOnly).toBe(1);
    expect(changedElsewhere.tombstones).toEqual([]);
  });
});

describe("planMerge / replacement strategies", () => {
  it("push-local replaces every spreadsheet data record with local data", () => {
    const local = localData({
      transactions: [makeTransaction("local", "2026-01-01T00:00:00.000Z")],
    });
    const remote = remoteSnapshot({
      data: {
        ...EMPTY_DATA,
        transactions: [makeTransaction("remote", "2026-01-01T00:00:00.000Z")],
      },
    });

    const plan = planMerge(local, remote, options({ strategy: "push-local" }));

    expect(plan.data.transactions.map((record) => record.id)).toEqual(["local"]);
    expect(plan.remoteWrites.transactions?.map((record) => record.id)).toEqual(["local"]);
    expect(plan.remoteDeletes.transactions).toEqual(["remote"]);
    expect(plan.preview.remoteDeletions).toBe(1);
    expect(plan.preview.warnings.join(" ")).toMatch(/replaces the spreadsheet/i);
  });

  it("pull-remote replaces local data but keeps device-local settings", () => {
    const localSettings: AppSettings = {
      ...defaultSettings(),
      storageMode: "google-sheets",
      lastSyncedAt: "2026-01-02T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    const remoteSettings: AppSettings = {
      ...defaultSettings(),
      storageMode: "local",
      lastSyncedAt: null,
      updatedAt: "2026-01-02T00:00:00.000Z",
    };
    const local = localData({
      transactions: [makeTransaction("local", NOW)],
      settings: [localSettings],
    });
    const remote = remoteSnapshot({
      data: {
        ...EMPTY_DATA,
        transactions: [makeTransaction("remote", NOW)],
        settings: [remoteSettings],
      },
    });

    const plan = planMerge(local, remote, options({ strategy: "pull-remote" }));

    expect(plan.data.transactions.map((record) => record.id)).toEqual(["remote"]);
    expect(plan.localDeletes.transactions).toEqual(["local"]);
    expect(plan.data.settings[0].storageMode).toBe("google-sheets");
    expect(plan.data.settings[0].lastSyncedAt).toBe("2026-01-02T00:00:00.000Z");
  });
});

describe("planMerge / settings and system records", () => {
  it("prefers spreadsheets' system categories on first connect", () => {
    const local = localData({
      categories: [makeCategory("sys_food", "Food (local)", "2026-01-02T00:00:00.000Z")],
    });
    const remote = remoteSnapshot({
      data: {
        ...EMPTY_DATA,
        categories: [makeCategory("sys_food", "Food (remote)", "2026-01-01T00:00:00.000Z")],
      },
    });

    const plan = planMerge(local, remote, options({ firstConnect: true }));

    expect(plan.data.categories[0].name).toBe("Food (remote)");
    expect(plan.localWrites.categories?.[0].name).toBe("Food (remote)");
  });

  it("never syncs storageMode or lastSyncedAt between devices", () => {
    const localSettings: AppSettings = {
      ...defaultSettings(),
      storageMode: "google-sheets",
      lastSyncedAt: "2026-01-02T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    const remoteSettings: AppSettings = {
      ...defaultSettings(),
      storageMode: "local",
      lastSyncedAt: null,
      updatedAt: "2026-01-02T00:00:00.000Z",
    };

    const plan = planMerge(
      localData({ settings: [localSettings] }),
      remoteSnapshot({ data: { ...EMPTY_DATA, settings: [remoteSettings] } }),
      options(),
    );

    expect(plan.data.settings[0].storageMode).toBe("google-sheets");
    expect(plan.data.settings[0].lastSyncedAt).toBe("2026-01-02T00:00:00.000Z");
    // The content is identical once device-local fields are excluded, so no
    // settings write is generated in either direction.
    expect(plan.remoteWrites.settings).toBeUndefined();
    expect(plan.localWrites.settings).toBeUndefined();
  });
});
