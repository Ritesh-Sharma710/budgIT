import { beforeEach, describe, expect, it } from "vitest";
import { clearAll } from "./backup";
import { db } from "./db";
import { ensureSeeded, settingsRepo } from "./repositories";

beforeEach(async () => {
  await clearAll();
});

describe("settingsRepo", () => {
  it("reads a default without writing from a live-query context", async () => {
    // `useSettings()` calls this inside Dexie's readonly liveQuery transaction.
    // Writing here throws ReadOnlyError and can blank the whole app after an
    // erase, so get() must stay read-only.
    const settings = await settingsRepo.get();

    expect(settings.id).toBe("app");
    expect(settings.currency).toBe("INR");
    expect(await db.settings.count()).toBe(0);
  });

  it("persists a default only when a write is explicitly requested", async () => {
    const patched = await settingsRepo.patch({ currency: "USD" });

    expect(patched.currency).toBe("USD");
    expect((await db.settings.get("app"))?.currency).toBe("USD");
    expect(await db.settings.count()).toBe(1);
  });

  it("records the sync timestamp without bumping the user-edit timestamp", async () => {
    await ensureSeeded();
    const before = await settingsRepo.get();

    await settingsRepo.setLastSyncedAt("2026-01-02T03:04:05.000Z");
    const after = await settingsRepo.get();

    expect(after.lastSyncedAt).toBe("2026-01-02T03:04:05.000Z");
    expect(after.updatedAt).toBe(before.updatedAt);
  });
});
