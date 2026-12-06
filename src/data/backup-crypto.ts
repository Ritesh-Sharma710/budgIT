/**
 * Client-side encryption for portable JSON backups.
 *
 * AES-256-GCM gives confidentiality and an authentication tag, so a wrong
 * password or a modified file is rejected before any data is restored.
 * PBKDF2-SHA-256 stretches the user's password with a fresh random salt.
 *
 * The password and derived key are never persisted. Losing the password means
 * the encrypted file cannot be recovered.
 */

import { serializeBackup, validateBackup, type BackupPayload } from "./backup";

export const ENCRYPTED_BACKUP_KIND = "budgIT-encrypted-backup";
export const ENCRYPTED_BACKUP_VERSION = 1;
export const PBKDF2_ITERATIONS = 310_000;
export const SALT_BYTES = 16;
export const IV_BYTES = 12;

export interface EncryptedBackupEnvelope {
  app: "budgIT";
  kind: typeof ENCRYPTED_BACKUP_KIND;
  version: number;
  createdAt: string;
  kdf: {
    name: "PBKDF2";
    hash: "SHA-256";
    iterations: number;
    salt: string;
  };
  cipher: {
    name: "AES-GCM";
    iv: string;
  };
  ciphertext: string;
}

export function isEncryptedBackup(value: unknown): value is EncryptedBackupEnvelope {
  if (!value || typeof value !== "object") return false;
  const record = value as Partial<EncryptedBackupEnvelope>;
  return (
    record.app === "budgIT" &&
    record.kind === ENCRYPTED_BACKUP_KIND &&
    typeof record.version === "number" &&
    Boolean(record.kdf) &&
    typeof record.kdf?.salt === "string" &&
    Boolean(record.cipher) &&
    typeof record.cipher?.iv === "string" &&
    typeof record.ciphertext === "string"
  );
}

export function serializeEncryptedBackup(envelope: EncryptedBackupEnvelope): string {
  return JSON.stringify(envelope, null, 2);
}

export function isWebCryptoAvailable(): boolean {
  return typeof globalThis.crypto !== "undefined" && Boolean(globalThis.crypto.subtle);
}

function getSubtle(): SubtleCrypto {
  if (!isWebCryptoAvailable()) {
    throw new Error(
      "This browser does not support Web Crypto, so encrypted backups are unavailable here.",
    );
  }
  return globalThis.crypto.subtle;
}

function randomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  globalThis.crypto.getRandomValues(bytes);
  return bytes;
}

/** Copy into a plain ArrayBuffer so SubtleCrypto's DOM types are satisfied. */
function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

async function deriveKey(
  password: string,
  salt: Uint8Array,
  iterations: number,
): Promise<CryptoKey> {
  const subtle = getSubtle();
  const material = await subtle.importKey(
    "raw",
    toArrayBuffer(new TextEncoder().encode(password)),
    "PBKDF2",
    false,
    ["deriveKey"],
  );
  return subtle.deriveKey(
    { name: "PBKDF2", salt: toArrayBuffer(salt), iterations, hash: "SHA-256" },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

export async function encryptBackup(
  payload: BackupPayload,
  password: string,
): Promise<EncryptedBackupEnvelope> {
  if (!password) throw new Error("A backup password is required.");
  if (!isWebCryptoAvailable()) {
    throw new Error("This browser does not support encrypted backups.");
  }

  const subtle = getSubtle();
  const salt = randomBytes(SALT_BYTES);
  const iv = randomBytes(IV_BYTES);
  const key = await deriveKey(password, salt, PBKDF2_ITERATIONS);
  const plaintext = new TextEncoder().encode(serializeBackup(payload));
  const ciphertext = await subtle.encrypt(
    { name: "AES-GCM", iv: toArrayBuffer(iv) },
    key,
    toArrayBuffer(plaintext),
  );

  return {
    app: "budgIT",
    kind: ENCRYPTED_BACKUP_KIND,
    version: ENCRYPTED_BACKUP_VERSION,
    createdAt: new Date().toISOString(),
    kdf: {
      name: "PBKDF2",
      hash: "SHA-256",
      iterations: PBKDF2_ITERATIONS,
      salt: bytesToBase64(salt),
    },
    cipher: {
      name: "AES-GCM",
      iv: bytesToBase64(iv),
    },
    ciphertext: bytesToBase64(new Uint8Array(ciphertext)),
  };
}

export async function decryptBackup(
  envelope: EncryptedBackupEnvelope,
  password: string,
): Promise<BackupPayload> {
  if (!isEncryptedBackup(envelope)) {
    throw new Error("That file is not a budgIT encrypted backup.");
  }
  if (envelope.version > ENCRYPTED_BACKUP_VERSION) {
    throw new Error(
      `This encrypted backup uses format v${envelope.version}; update the app before restoring it.`,
    );
  }
  if (!password) throw new Error("Enter the backup password.");

  const salt = base64ToBytes(envelope.kdf.salt);
  const iv = base64ToBytes(envelope.cipher.iv);
  if (salt.length !== SALT_BYTES) throw new Error("The encrypted backup has an invalid salt.");
  if (iv.length !== IV_BYTES) throw new Error("The encrypted backup has an invalid IV.");

  const iterations =
    Number.isFinite(envelope.kdf.iterations) && envelope.kdf.iterations > 0
      ? envelope.kdf.iterations
      : PBKDF2_ITERATIONS;

  let plaintext: ArrayBuffer;
  try {
    const key = await deriveKey(password, salt, iterations);
    plaintext = await getSubtle().decrypt(
      { name: "AES-GCM", iv: toArrayBuffer(iv) },
      key,
      toArrayBuffer(base64ToBytes(envelope.ciphertext)),
    );
  } catch {
    throw new Error(
      "Incorrect password, or the encrypted backup is corrupted. Nothing was changed.",
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(plaintext));
  } catch {
    throw new Error("The encrypted backup decrypted, but its contents are not valid JSON.");
  }

  const validation = validateBackup(parsed);
  if (!validation.ok || !validation.payload) {
    throw new Error(
      `The encrypted backup is not valid: ${validation.errors.join(" ") || "unknown error"}`,
    );
  }
  return validation.payload;
}
