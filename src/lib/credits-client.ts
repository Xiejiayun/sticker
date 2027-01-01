"use client";

export interface CreditsBalanceSnapshot {
  balance: number | null;
  userId: string | null;
  fetchedAt: number;
}

export interface CreditSnapshot {
  userId?: unknown;
  balance?: unknown;
  readAtMicros?: unknown;
  gridCosts?: { "3x3"?: unknown; "4x4"?: unknown };
  lookExploreCost?: unknown;
  isAdmin?: unknown;
}

export interface StudioCreditCosts {
  cost3x3: number;
  cost4x4: number;
  lookExploreCost: number;
}

export function isCreditBalance(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function isCreditCost(value: unknown): value is number {
  return isCreditBalance(value) && value > 0;
}

type WalletSessionIssue = "changed" | "signed-out";

const DEFAULT_TTL_MS = 15_000;

let cachedBalance: number | null = null;
let cachedStudioCosts: StudioCreditCosts | null = null;
let cachedIsAdmin = false;
let cachedUserId: string | null = null;
let inactiveWallet: { userId: string; reason: WalletSessionIssue } | null = null;
let cachedAt = 0;
let inFlightRequest: Promise<number | null> | null = null;
let cacheEpoch = 0;
let lastInvalidation = 0;
let lastSnapshot: { published: number; readAtMicros: number | null } | null = null;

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

export function getCachedCreditsBalance(userId: string | null): number | null {
  return userId && cachedUserId === userId ? cachedBalance : null;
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

export function setCachedBalance(balance: number | null, userId: string | null): void {
  if (!userId || userId !== cachedUserId || (balance !== null && !isCreditBalance(balance))) return;
  invalidateCreditsCache();
  cachedBalance = balance;
  if (balance !== null) cachedAt = Date.now();
  notifyListeners(balance);
}

// A receipt describes the wallet at the time of the transaction. After another
// update or a sign-out and return, re-read the wallet instead of replaying it.
export function createReceiptBalanceUpdater(userId: string) {
  const epoch = cacheEpoch;
  return (balance: number) => {
    if (cachedUserId !== userId || !isCreditBalance(balance)) return;
    if (epoch === cacheEpoch) {
      setCachedBalance(balance, userId);
    } else {
      void fetchCreditsBalanceSummary({ userId, force: true });
    }
  };
}

export function invalidateCreditsCache(): void {
  lastInvalidation = ++cacheEpoch;
  lastSnapshot = null;
  cachedAt = 0;
  inFlightRequest = null;
}

export function refreshUnconfirmedBalance(userId: string): void {
  if (cachedUserId !== userId) return;
  setCachedBalance(null, userId);
  void fetchCreditsBalanceSummary({ userId, force: true });
}

// Only the current session may select an owner. A delayed payment or generation
// response must never switch the store back to the account that submitted it.
export function resetCreditsStore(userId: string | null = null): void {
  if (cachedUserId === userId && inactiveWallet === null) return;
  clearWallet(userId, null);
}

export function getWalletSessionIssue(userId: string | null): WalletSessionIssue | null {
  return inactiveWallet?.userId === userId ? inactiveWallet.reason : null;
}

export function markWalletAccountChanged(userId: string, reason: WalletSessionIssue = "changed"): void {
  if (userId && userId === cachedUserId) clearWallet(null, { userId, reason });
}

function clearWallet(userId: string | null, previousAccount: typeof inactiveWallet) {
  invalidateCreditsCache();
  cachedUserId = userId;
  inactiveWallet = previousAccount;
  cachedBalance = null;
  cachedStudioCosts = null;
  cachedIsAdmin = false;
  notifyListeners(null);
  notifyAdminListeners(false);
}

// Capture the read before starting fetch, including each pricing page poll.
export function createCreditsSnapshotUpdater(userId: string) {
  const started = ++cacheEpoch;
  return (data: CreditSnapshot | null): number | null => {
    if (!userId || userId !== cachedUserId || started < lastInvalidation || !data) return null;
    // Another tab may have switched accounts before the session hook refreshed.
    // Never select the new owner from the response. Older Workers omitted userId.
    if (data.userId !== undefined && data.userId !== userId) {
      markWalletAccountChanged(userId);
      return null;
    }
    if (!isCreditBalance(data.balance)) return null;
    const stamp = data.readAtMicros;
    const readAtMicros = typeof stamp === "number" && Number.isSafeInteger(stamp) && stamp > 0 ? stamp : null;
    // If a different read published while this one was pending, only a later
    // SQL snapshot may replace it. Legacy responses have no ordering evidence.
    if (
      lastSnapshot && lastSnapshot.published > started &&
      (!readAtMicros || !lastSnapshot.readAtMicros || readAtMicros <= lastSnapshot.readAtMicros)
    ) {
      return null;
    }
    const cost3x3 = data.gridCosts?.["3x3"];
    const cost4x4 = data.gridCosts?.["4x4"];
    const lookExploreCost = data.lookExploreCost;
    lastSnapshot = { published: ++cacheEpoch, readAtMicros };
    cachedBalance = data.balance;
    cachedStudioCosts = isCreditCost(cost3x3) && isCreditCost(cost4x4) && isCreditCost(lookExploreCost)
      ? { cost3x3, cost4x4, lookExploreCost }
      : null;
    cachedIsAdmin = data.isAdmin === true;
    cachedAt = Date.now();
    notifyListeners(data.balance);
    notifyAdminListeners(cachedIsAdmin);
    return data.balance;
  };
}

export async function fetchCreditsBalanceSummary(options: {
  userId: string;
  force?: boolean;
  ttlMs?: number;
}): Promise<number | null> {
  const { userId, force = false, ttlMs = DEFAULT_TTL_MS } = options;
  if (!userId || userId !== cachedUserId) return null;

  const now = Date.now();
  if (
    !force &&
    cachedBalance !== null &&
    cachedAt > 0 &&
    now - cachedAt < ttlMs
  ) {
    return cachedBalance;
  }

  if (!force && inFlightRequest) {
    return inFlightRequest;
  }

  const publish = createCreditsSnapshotUpdater(userId);
  const request: Promise<number | null> = fetch("/api/credits?summary=1")
    .then(async (res) => {
      if (inFlightRequest !== request) return null;
      if (res.status === 401) markWalletAccountChanged(userId, "signed-out");
      if (!res.ok) return null;
      const data = (await res.json()) as CreditSnapshot | null;
      // A forced summary supersedes an older summary, even if it failed.
      return inFlightRequest === request ? publish(data) : null;
    })
    .catch(() => null)
    .finally(() => {
      if (inFlightRequest === request) {
        inFlightRequest = null;
      }
    });

  inFlightRequest = request;
  return request;
}
