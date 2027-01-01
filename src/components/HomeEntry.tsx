"use client";

import { useEffect, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useSession } from "@/lib/auth-client";
import { NavigationLink } from "./NavigationLink";

export function HomeCreationLink({ className, children }: { className: string; children: ReactNode }) {
  return (
    <NavigationLink
      href="/studio"
      className={className}
      onFocus={({ currentTarget: link }) => {
        if (!link.matches(":focus-visible")) return;
        // Native focus can leave most of the link below the fold or under the sticky header.
        const top = (document.querySelector("header")?.getBoundingClientRect().bottom ?? 0) + 6;
        const bottom = document.documentElement.clientHeight - 6;
        const box = link.getBoundingClientRect();
        if (box.top < top || box.bottom > bottom) {
          window.scrollBy(0, box.top + box.height / 2 - (top + bottom) / 2);
        }
      }}
    >
      {children}
    </NavigationLink>
  );
}

export function HomeEntry({ children }: { children: ReactNode }) {
  const { data: session, isPending } = useSession();
  const signedIn = Boolean(session?.user);
  const [hasShownLanding, setHasShownLanding] = useState(false);
  const awaitingInitialSession = isPending && !hasShownLanding;
  const router = useRouter();
  const translate = useTranslations("common");

  useEffect(() => {
    if (signedIn) {
      router.replace(`/studio${window.location.search}`);
    } else if (!isPending) {
      setHasShownLanding(true);
    }
  }, [isPending, router, signedIn]);

  return (
    <>
      {(awaitingInitialSession || signedIn) && (
        <p role="status" className="mx-auto max-w-6xl px-4 py-10 text-sm text-muted sm:px-6 noscript:hidden">
          {translate("loading")}
        </p>
      )}
      {!signedIn && (
        <div className={`mx-auto max-w-6xl space-y-20 px-4 py-10 sm:px-6 sm:py-14 ${awaitingInitialSession ? "hidden noscript:block" : ""}`}>
          {children}
        </div>
      )}
    </>
  );
}
