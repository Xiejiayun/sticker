import type { StoreAssetKind } from "@/lib/ai/types";
import { isCreditBalance } from "@/lib/credits-client";
import { UUID_RE } from "@/lib/pack-request-id";
import { MEDIA_PREFIX, storeAssetKindForKey } from "@/lib/storage/media";

export type AssetRequest = { kind: StoreAssetKind; clientRequestId: string };

export function pendingAsset(key: string): AssetRequest | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(key) ?? "null");
    if (typeof value?.clientRequestId !== "string" || !UUID_RE.test(value.clientRequestId) ||
      !["cover", "icon", "banner", "reward_guide", "reward_thanks"].includes(value.kind)) return null;
    return { kind: value.kind, clientRequestId: value.clientRequestId };
  } catch {
    return null;
  }
}

export function savePendingAsset(key: string, request: AssetRequest | null) {
  try {
    if (request) sessionStorage.setItem(key, JSON.stringify(request));
    else sessionStorage.removeItem(key);
  } catch {
    // The in-page recovery state still prevents resubmission if storage is blocked.
    console.warn("Could not persist store asset request status");
  }
}

// A successful POST and a later receipt lookup must identify the same paid image.
export function assetReceipt(
  data: { kind?: string; clientRequestId?: string; status?: string; remainingBalance?: number; imageUrl?: string },
  request: AssetRequest, userId: string, packId: string
) {
  const { kind } = request;
  const { clientRequestId } = data;
  if (data.kind !== kind || typeof clientRequestId !== "string" || !UUID_RE.test(clientRequestId) ||
    clientRequestId.toLowerCase() !== request.clientRequestId.toLowerCase() || !isCreditBalance(data.remainingBalance)) {
    throw new Error("Invalid asset receipt");
  }
  const { remainingBalance } = data;
  if (data.status === "REFUNDED") return { remainingBalance, imageUrl: null };
  if (data.status !== "COMPLETED" || typeof data.imageUrl !== "string") throw new Error("Incomplete asset receipt");
  const url = new URL(data.imageUrl);
  const key = url.pathname.slice(MEDIA_PREFIX.length);
  if (url.origin !== location.origin || url.username || url.password || !url.pathname.startsWith(MEDIA_PREFIX) ||
    !key.startsWith(`packs/${userId}/${packId}/assets/${kind}-${clientRequestId}.`) || storeAssetKindForKey(key) !== kind) {
    throw new Error("Unexpected asset image");
  }
  return { remainingBalance, imageUrl: data.imageUrl };
}
