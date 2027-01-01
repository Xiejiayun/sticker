"use client";

import { useEffect, useRef, type ComponentProps, type RefObject } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

const HOVER_DELAY_MS = 80;

function clearTimer(timer: RefObject<number | undefined>) {
  window.clearTimeout(timer.current);
  timer.current = undefined;
}

export function NavigationLink(props: ComponentProps<typeof Link>) {
  const router = useRouter();
  const { href, prefetch } = props;
  const hovered = useRef(false);
  const timer = useRef<number | undefined>(undefined);

  function cancelHover() {
    clearTimer(timer);
    hovered.current = false;
  }

  useEffect(() => cancelHover, [href, prefetch]);

  if (prefetch !== undefined || typeof href !== "string" || !href.startsWith("/") || href.startsWith("//")) {
    return <Link {...props} />;
  }

  // Warm the router directly so navigation can reuse the same request.
  const prefetchNow = () => {
    clearTimer(timer);
    router.prefetch(href);
  };

  return (
    <Link
      {...props}
      prefetch={false}
      onMouseMove={(event) => {
        // WebKit can report movement as a dialog closes under a stationary
        // pointer. Ignore brief passes and schedule only once per visit.
        if (!hovered.current) {
          hovered.current = true;
          timer.current = window.setTimeout(prefetchNow, HOVER_DELAY_MS);
        }
        props.onMouseMove?.(event);
      }}
      onMouseLeave={(event) => {
        cancelHover();
        props.onMouseLeave?.(event);
      }}
      onClick={(event) => {
        // WebKit can navigate without focusing the link first.
        clearTimer(timer);
        props.onClick?.(event);
      }}
      onFocus={(event) => {
        prefetchNow();
        props.onFocus?.(event);
      }}
      onTouchStart={(event) => {
        prefetchNow();
        props.onTouchStart?.(event);
      }}
    />
  );
}
