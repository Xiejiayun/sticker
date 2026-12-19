"use client";

import { useEffect, useState } from "react";
import type { PaginationInfo } from "./admin-i18n";

export function useAdminList<Rows>(url: string, refreshKey: number, requestFailed: string) {
  type Page = Rows & { pagination: PaginationInfo };
  const [result, setResult] = useState<{
    url: string;
    refreshKey: number;
    data: Page | null;
    error: string | null;
  } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setResult(null);

    async function load() {
      try {
        const response = await fetch(url, { cache: "no-store", signal });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = (await response.json()) as Page;
        if (!data?.pagination) throw new Error(requestFailed);
        if (!signal.aborted) setResult({ url, refreshKey, data, error: null });
      } catch (error) {
        if (signal.aborted) return;
        setResult({
          url,
          refreshKey,
          data: null,
          error: error instanceof Error ? error.message : requestFailed,
        });
      }
    }

    void load();
    return () => controller.abort();
  }, [url, refreshKey, requestFailed]);

  const current = result?.url === url && result.refreshKey === refreshKey ? result : null;
  return {
    data: current?.data,
    pagination: current?.data?.pagination,
    error: current?.error,
    loading: current === null,
  };
}
