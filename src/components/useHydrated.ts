"use client";

import { useSyncExternalStore } from "react";

// React switches snapshots after hydration. Client-only mounts are ready immediately.
const subscribe = () => () => undefined;

export function useHydrated() {
  return useSyncExternalStore(subscribe, () => true, () => false);
}
