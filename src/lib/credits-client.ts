"use client";

export interface CreditsBalanceSnapshot {
  balance: number | null;
  userId: string | null;
  fetchedAt: number;
}

const DEFAULT_TTL_MS = 15_000;

let cachedBalance: number | null = null;
let cachedUserId: string | null = null;
let cachedAt = 0;
let inFlightUserId: string | null = null;
let inFlightRequest: Promise<number | null> | null = null;
let cacheEpoch = 0;

const listeners = new Set<(balance: number | null) => void>();

function notifyListeners(balance: number | null) {
  for (const listener of listeners) {
    try {
      listener(balance);
    } catch {
      // Never let one subscriber break others
    }
  }
}

export function getCachedCreditsBalance(userId?: string | null): number | null {
  if (userId && cachedUserId && cachedUserId !== userId) {
    return null;
  }
  return cachedBalance;
}

export function subscribeCreditsBalance(
  listener: (balance: number | null) => void
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function setCachedBalance(balance: number | null, userId?: string | null): void {
  cacheEpoch++;
  if (balance === null) {
    cachedBalance = null;
    cachedUserId = userId ?? null;
    cachedAt = 0;
    inFlightRequest = null;
    inFlightUserId = null;
    notifyListeners(null);
    return;
  }
  cachedBalance = balance;
  if (userId !== undefined) {
    cachedUserId = userId;
  }
  cachedAt = Date.now();
  notifyListeners(balance);
}

export function invalidateCreditsCache(): void {
  cacheEpoch++;
  cachedAt = 0;
  inFlightRequest = null;
  inFlightUserId = null;
}

export function resetCreditsStore(): void {
  cacheEpoch++;
  cachedBalance = null;
  cachedUserId = null;
  cachedAt = 0;
  inFlightRequest = null;
  inFlightUserId = null;
  notifyListeners(null);
}

export async function fetchCreditsBalanceSummary(options?: {
  userId?: string | null;
  force?: boolean;
  ttlMs?: number;
}): Promise<number | null> {
  const userId = options?.userId ?? null;
  const force = options?.force ?? false;
  const ttlMs = options?.ttlMs ?? DEFAULT_TTL_MS;

  if (userId && cachedUserId && cachedUserId !== userId) {
    resetCreditsStore();
  }

  const now = Date.now();
  if (
    !force &&
    cachedBalance !== null &&
    cachedAt > 0 &&
    now - cachedAt < ttlMs &&
    (!userId || !cachedUserId || cachedUserId === userId)
  ) {
    return cachedBalance;
  }

  if (!force && inFlightRequest && inFlightUserId === userId) {
    return inFlightRequest;
  }

  const requestEpoch = cacheEpoch;
  const request = fetch("/api/credits?summary=1")
    .then(async (res) => {
      if (!res.ok) return null;
      const data = (await res.json()) as { balance?: unknown };
      return typeof data?.balance === "number" ? data.balance : null;
    })
    .then((balance) => {
      if (cacheEpoch === requestEpoch && typeof balance === "number") {
        cachedBalance = balance;
        cachedUserId = userId;
        cachedAt = Date.now();
        notifyListeners(balance);
      }
      return balance;
    })
    .catch(() => null)
    .finally(() => {
      if (inFlightRequest === request) {
        inFlightRequest = null;
        inFlightUserId = null;
      }
    });

  inFlightUserId = userId;
  inFlightRequest = request;
  return request;
}
