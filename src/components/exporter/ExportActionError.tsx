"use client";

export function revealExportError(alert: HTMLElement | null) {
  alert?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

export function ExportActionError({
  message,
  compact = false,
  reveal = true,
}: { message: string; compact?: boolean; reveal?: boolean }) {
  return (
    <p
      ref={reveal ? revealExportError : undefined}
      role="alert"
      className={`scroll-my-2 rounded-xl border-2 border-[#EE5253] bg-[#FFF0F0] font-bold text-[#991B1B] [overflow-wrap:anywhere] ${
        compact ? "-mx-1 p-1 text-[11px] leading-tight" : "p-2 text-xs"
      }`}
    >
      {message}
    </p>
  );
}
