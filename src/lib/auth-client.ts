"use client";

import { createAuthClient } from "better-auth/react";
import { useSyncExternalStore } from "react";

const authBaseURL =
  typeof window !== "undefined" ? "" : process.env.NEXT_PUBLIC_APP_URL || "";

export const authClient = createAuthClient({
  baseURL: authBaseURL,
  // AuthForm must check that the request is still current before navigating.
  // The built-in redirect plugin runs before signIn.social resolves.
  disableDefaultFetchPlugins: true,
});

export const { signIn } = authClient;

type Session = NonNullable<ReturnType<typeof authClient.useSession>["data"]>;
type SignOutStatus = "pending" | "failed" | "confirmed";
// Confirmations can arrive out of order after another tab switches accounts.
const signOuts = new Map<string, SignOutStatus>();
const listeners = new Set<() => void>();

function sessionKey(current: Session) {
  return JSON.stringify([current.user.id, current.session?.id]);
}

function subscribeSignOut(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function setSignOutStatus(key: string, status: SignOutStatus | null) {
  if (status) signOuts.set(key, status);
  else signOuts.delete(key);
  for (const listener of listeners) listener();
}

// Better Auth keeps the last session while refreshing and after a failed refresh.
// Hide only the confirmed sign-out, never a new login by the same person.
export function useSession() {
  const state = authClient.useSession();
  const ended = useSyncExternalStore(
    subscribeSignOut,
    () => signOuts.size > 0 && !!state.data?.user && signOuts.get(sessionKey(state.data)) === "confirmed",
    () => false
  );
  return ended ? { ...state, data: null, isPending: false } : state;
}

export function useSignOut(current: Session | null) {
  const key = current?.user ? sessionKey(current) : null;
  const status = useSyncExternalStore(
    subscribeSignOut,
    () => key ? signOuts.get(key) : undefined,
    () => undefined
  );

  async function signOut() {
    if (!key || signOuts.get(key) === "pending" || signOuts.get(key) === "confirmed") return;
    setSignOutStatus(key, "pending");
    // Cover the response body too. A second session can sign out independently.
    const request = new AbortController();
    const timeout = window.setTimeout(() => {
      request.abort();
      setSignOutStatus(key, "failed");
    }, 20_000);
    try {
      const result = await authClient.signOut({ fetchOptions: { signal: request.signal } });
      if (!request.signal.aborted) setSignOutStatus(key, result.data?.success === true ? "confirmed" : "failed");
    } catch {
      if (!request.signal.aborted) setSignOutStatus(key, "failed");
    } finally {
      window.clearTimeout(timeout);
    }
  }

  function dismissError() {
    if (key && signOuts.get(key) === "failed") setSignOutStatus(key, null);
  }

  return { signOut, pending: status === "pending", failed: status === "failed", dismissError };
}
