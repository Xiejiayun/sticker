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
// Confirmations can arrive out of order after another tab switches accounts.
const signedOut = new Set<string>();
const listeners = new Set<() => void>();

function sessionKey(current: Session) {
  return JSON.stringify([current.user.id, current.session?.id]);
}

function subscribeSignOut(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

// Better Auth keeps the last session while refreshing and after a failed refresh.
// Hide only the confirmed sign-out, never a new login by the same person.
export function useSession() {
  const state = authClient.useSession();
  const ended = useSyncExternalStore(
    subscribeSignOut,
    () => signedOut.size > 0 && !!state.data?.user && signedOut.has(sessionKey(state.data)),
    () => false
  );
  return ended ? { ...state, data: null, isPending: false } : state;
}

export async function signOut(current: Session) {
  const result = await authClient.signOut();
  if (result.data?.success === true) {
    signedOut.add(sessionKey(current));
    for (const listener of listeners) listener();
  }
  return result;
}
