export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isValidUuid(value: string): boolean {
  return UUID_RE.test(value);
}

/**
 * Deterministically derives a user-scoped RFC 4122 v5-shaped UUID from
 * (userId, clientRequestId). Two different users supplying the same
 * clientRequestId produce distinct pack IDs, preventing cross-user collisions
 * or existence leaks while letting the owner recover an in-flight/completed
 * pack by ID after a lost HTTP response.
 */
export async function derivePackIdFromRequest(
  userId: string,
  clientRequestId: string
): Promise<string> {
  const normalized = clientRequestId.trim().toLowerCase();
  const payload = new TextEncoder().encode(`sticker-pack-req-v1:${userId}:${normalized}`);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", payload));
  const bytes = digest.slice(0, 16);
  // Set RFC 4122 version (5) and variant (10xx) bits.
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;

  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}
