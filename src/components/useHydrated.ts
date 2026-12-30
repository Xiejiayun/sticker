"use client";

import { useSyncExternalStore } from "react";

// React switches snapshots after hydration. Client-only mounts are ready immediately.
const subscribe = () => () => undefined;

// Firefox restores the previous disabled state even on buttons during reload.
// Its button-specific autocomplete extension is absent from React's button type.
export const preventButtonRestore = { autoComplete: "off" } as const;

export function useHydrated() {
  return useSyncExternalStore(subscribe, () => true, () => false);
}
