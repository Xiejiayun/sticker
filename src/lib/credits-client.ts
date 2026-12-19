"use client";

export interface CreditsBalanceSnapshot {
  balance: number | null;
  userId: string | null;
  fetchedAt: number;
}

export interface StudioCreditCosts {
  cost3x3: number;
  cost4x4: number;
  lookExploreCost: number;
}

export function isCreditCost(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

const DEFAULT_TTL_MS = 15_000;

let cachedBalance: number | null = null;
let cachedStudioCosts: StudioCreditCosts | null = null;
let cachedIsAdmin = false;
let cachedUserId: string | null = null;
let cachedAt = 0;
let inFlightUserId: string | null = null;
let inFlightRequest: Promise<number | null> | null = null;
let cacheEpoch = 0;

const listeners = new Set<(balance: number | null) => void>();
const adminListeners = new Set<(isAdmin: boolean) => void>();

function notifyListeners(balance: number | null) {
  for (const listener of listeners) {
    try {
      listener(balance);
    } catch {
      // Never let one subscriber break others
    }
  }
}

function notifyAdminListeners(isAdmin: boolean) {
  for (const listener of adminListeners) {
    try {
      listener(isAdmin);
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

export function getCachedStudioCosts(userId: string | null): StudioCreditCosts | null {
  return userId && cachedUserId === userId ? cachedStudioCosts : null;
}

export function getCachedIsAdmin(userId?: string | null): boolean {
  if (!userId || cachedUserId !== userId) {
    return false;
  }
  return cachedIsAdmin;
}

export function subscribeCreditsBalance(
  listener: (balance: number | null) => void
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function subscribeIsAdmin(
  listener: (isAdmin: boolean) => void
): () => void {
  adminListeners.add(listener);
  return () => {
    adminListeners.delete(listener);
  };
}

export function setCachedBalance(balance: number | null, userId?: string | null): void {
  cacheEpoch++;
  if (userId !== undefined && userId !== cachedUserId) cachedStudioCosts = null;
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
    if (cachedUserId && cachedUserId !== userId) {
      cachedIsAdmin = false;
      notifyAdminListeners(false);
    }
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

export function refreshUnconfirmedBalance(userId: string): void {
  if (cachedUserId && cachedUserId !== userId) return;
  setCachedBalance(null, userId);
  void fetchCreditsBalanceSummary({ userId, force: true });
}

export function resetCreditsStore(): void {
  cacheEpoch++;
  cachedBalance = null;
  cachedStudioCosts = null;
  cachedIsAdmin = false;
  cachedUserId = null;
  cachedAt = 0;
  inFlightRequest = null;
  inFlightUserId = null;
  notifyListeners(null);
  notifyAdminListeners(false);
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
      const data = (await res.json()) as {
        balance?: unknown;
        isAdmin?: unknown;
        gridCosts?: { "3x3"?: unknown; "4x4"?: unknown };
        lookExploreCost?: unknown;
      };
      const cost3x3 = data?.gridCosts?.["3x3"];
      const cost4x4 = data?.gridCosts?.["4x4"];
      const lookExploreCost = data?.lookExploreCost;
      return {
        balance: typeof data?.balance === "number" ? data.balance : null,
        isAdmin: data?.isAdmin === true,
        costs: isCreditCost(cost3x3) && isCreditCost(cost4x4) && isCreditCost(lookExploreCost)
          ? { cost3x3, cost4x4, lookExploreCost }
          : null,
      };
    })
    .then((summary) => {
      if (cacheEpoch !== requestEpoch) return null;
      if (summary && typeof summary.balance === "number") {
        cachedBalance = summary.balance;
        cachedStudioCosts = summary.costs;
        cachedIsAdmin = summary.isAdmin;
        cachedUserId = userId;
        cachedAt = Date.now();
        notifyListeners(summary.balance);
        notifyAdminListeners(summary.isAdmin);
      }
      return summary?.balance ?? null;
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
