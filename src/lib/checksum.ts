/**
 * Small, dependency-free integrity helpers for portable JSON backups.
 *
 * Backups are plain JSON, so a fast non-cryptographic checksum is enough to
 * detect truncated downloads, accidental edits and partially written files.
 * Encrypted backups get stronger protection from AES-GCM's authentication tag.
 */

const FNV_OFFSET_BASIS = 0xcbf29ce484222325n;
const FNV_PRIME = 0x100000001b3n;
const FNV_MASK = 0xffffffffffffffffn;

/** FNV-1a, 64-bit, returned as a fixed-width lowercase hex string. */
export function fnv1a64(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let hash = FNV_OFFSET_BASIS;
  for (const byte of bytes) {
    hash ^= BigInt(byte);
    hash = (hash * FNV_PRIME) & FNV_MASK;
  }
  return hash.toString(16).padStart(16, "0");
}

/**
 * Deterministic JSON serialisation: object keys are sorted recursively so the
 * same logical backup always produces the same digest, regardless of property
 * insertion order.
 */
export function stableStringify(value: unknown): string {
  return JSON.stringify(sortValue(value));
}

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortValue);
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) sorted[key] = sortValue(record[key]);
    return sorted;
  }
  return value;
}

export function checksumOf(value: unknown): string {
  return fnv1a64(stableStringify(value));
}
