"use client";

import { useState, type ComponentProps } from "react";
import Link from "next/link";

export function NavigationLink(props: ComponentProps<typeof Link>) {
  const [requestedHref, setRequestedHref] = useState<string>();
  const { href } = props;
  if (
    props.prefetch !== undefined || typeof href !== "string" || requestedHref === href ||
    (href !== "/studio" && !href.startsWith("/packs/view?"))
  ) {
    return <Link {...props} />;
  }

  return (
    <Link
      {...props}
      prefetch={false}
      onMouseEnter={(event) => {
        setRequestedHref(href);
        props.onMouseEnter?.(event);
      }}
      onFocus={(event) => {
        setRequestedHref(href);
        props.onFocus?.(event);
      }}
      onTouchStart={(event) => {
        setRequestedHref(href);
        props.onTouchStart?.(event);
      }}
    />
  );
}
