"use client";

import type { ComponentProps } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

export function NavigationLink(props: ComponentProps<typeof Link>) {
  const router = useRouter();
  const { href } = props;
  if (
    props.prefetch !== undefined || typeof href !== "string" ||
    (href !== "/studio" && href !== "/auth" && !href.startsWith("/packs/view?"))
  ) {
    return <Link {...props} />;
  }

  // Populate the router cache during the event. Re-enabling viewport prefetch
  // after a render can issue a second request after navigation has started.
  return (
    <Link
      {...props}
      prefetch={false}
      onMouseEnter={(event) => {
        router.prefetch(href);
        props.onMouseEnter?.(event);
      }}
      onFocus={(event) => {
        router.prefetch(href);
        props.onFocus?.(event);
      }}
      onTouchStart={(event) => {
        router.prefetch(href);
        props.onTouchStart?.(event);
      }}
    />
  );
}
