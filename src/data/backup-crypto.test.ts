import { describe, expect, it } from "vitest";
import { computeBackupDigest, type BackupData, type BackupPayload } from "./backup";
import {
  decryptBackup,
  encryptBackup,
  isEncryptedBackup,
  serializeEncryptedBackup,
} from "./backup-crypto";
import { SCHEMA_VERSION, type Transaction } from "@/domain/types";

const NOW = "2026-01-01T00:00:00.000Z";

function makeTransaction(overrides: Partial<Transaction> = {}): Transaction {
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
    ...overrides,
  };
}

function makePayload(): BackupPayload {
  const data: BackupData = {
    transactions: [makeTransaction()],
    categories: [],
    paymentMethods: [],
    budgets: [],
    categoryBudgets: [],
    goals: [],
    goalContributions: [],
    recurring: [],
    settings: [],
  };
  return {
    app: "budgIT",
    schemaVersion: SCHEMA_VERSION,
    exportedAt: NOW,
    counts: { transactions: 1 },
    integrity: {
      algorithm: "fnv1a-64",
      digest: computeBackupDigest({ schemaVersion: SCHEMA_VERSION, data }),
    },
    data,
  };
}

describe("encrypted backups", () => {
  it("round-trips a payload with AES-256-GCM", async () => {
    const payload = makePayload();
    const envelope = await encryptBackup(payload, "correct horse battery staple");

    expect(isEncryptedBackup(envelope)).toBe(true);
    expect(envelope.kdf.name).toBe("PBKDF2");
    expect(envelope.kdf.hash).toBe("SHA-256");
    expect(envelope.kdf.iterations).toBeGreaterThanOrEqual(100_000);
    expect(envelope.cipher.name).toBe("AES-GCM");
    expect(envelope.kdf.salt.length).toBeGreaterThan(0);
    expect(envelope.cipher.iv.length).toBeGreaterThan(0);
    expect(envelope.ciphertext.length).toBeGreaterThan(0);

    const restored = await decryptBackup(envelope, "correct horse battery staple");
    expect(restored.data.transactions).toHaveLength(1);
    expect(restored.data.transactions[0].description).toBe("Coffee");
  });

  it("never stores the password or derived key in the file", async () => {
    const envelope = await encryptBackup(makePayload(), "my-secret-password");
    const text = serializeEncryptedBackup(envelope);
    expect(text).not.toContain("my-secret-password");
    expect(text).not.toContain("password");
    expect(text).not.toContain("key");
  });

  it("rejects a wrong password without returning data", async () => {
    const envelope = await encryptBackup(makePayload(), "right-password");
    await expect(decryptBackup(envelope, "wrong-password")).rejects.toThrow(/incorrect password/i);
  });

  it("rejects a modified ciphertext", async () => {
    const envelope = await encryptBackup(makePayload(), "right-password");
    const bytes = atob(envelope.ciphertext);
    const modified = `${bytes.slice(0, -1)}${bytes.endsWith("A") ? "B" : "A"}`;
    const tampered = { ...envelope, ciphertext: btoa(modified) };
    await expect(decryptBackup(tampered, "right-password")).rejects.toThrow(
      /incorrect password|corrupted/i,
    );
  });

  it("uses a fresh salt and IV for every encryption", async () => {
    const first = await encryptBackup(makePayload(), "same-password");
    const second = await encryptBackup(makePayload(), "same-password");
    expect(first.kdf.salt).not.toBe(second.kdf.salt);
    expect(first.cipher.iv).not.toBe(second.cipher.iv);
    expect(first.ciphertext).not.toBe(second.ciphertext);
  });
});
