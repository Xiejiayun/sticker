"use client";

import { useCopy } from "@/i18n/useCopy";

export function PreviewError({ onRetry }: { onRetry: () => void }) {
  const copy = useCopy();
  return (
    <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[#FFF0F0] p-2 text-xs font-bold text-[#991B1B]">
      <span className="min-w-0 [overflow-wrap:anywhere]">{copy("Preview unavailable. Retry without using credits.")}</span>
      <button
        type="button"
        className="cursor-pointer rounded-lg border border-current bg-white px-3 py-2"
        onClick={onRetry}
      >
        {copy("Retry")}
      </button>
    </div>
  );
}
