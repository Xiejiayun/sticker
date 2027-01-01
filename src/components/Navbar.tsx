"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { NavigationLink as Link } from "./NavigationLink";
import { useLocale, useTranslations } from "next-intl";
import { usePathname } from "next/navigation";
import { Coins, LoaderCircle, Menu, Shield, X } from "lucide-react";
import { useSession, useSignOut } from "@/lib/auth-client";
import {
  fetchCreditsBalanceSummary,
  getCachedCreditsBalance,
  getCachedIsAdmin,
  resetCreditsStore,
  subscribeCreditsBalance,
  subscribeIsAdmin,
} from "@/lib/credits-client";
import { LocaleSelector } from "./LocaleSwitchLink";
import { preventButtonRestore, useHydrated } from "./useHydrated";
import { extractLocalePrefix } from "@/i18n/locales";
import { useCopy } from "@/i18n/useCopy";

export function Navbar() {
  const t = useTranslations();
  const copy = useCopy();
  const locale = useLocale();
  const pathname = usePathname();
  const { data: session } = useSession();
  const { signOut, pending, failed, dismissError } = useSignOut(session);
  const userId = session?.user?.id ?? null;
  const [menuOpen, setMenuOpen] = useState(false);
  const menuId = useId();
  const menuButton = useRef<HTMLButtonElement>(null);
  const mobileMenu = useRef<HTMLElement>(null);
  const mobileSignOut = useRef<HTMLButtonElement>(null);
  const hydrated = useHydrated();
  const balance = useSyncExternalStore(subscribeCreditsBalance, () => getCachedCreditsBalance(userId), () => null);
  const isAdmin = useSyncExternalStore(subscribeIsAdmin, () => getCachedIsAdmin(userId), () => false);

  useEffect(() => {
    resetCreditsStore(userId);
    if (userId) void fetchCreditsBalanceSummary({ userId });
  }, [userId]);

  useEffect(() => {
    setMenuOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!userId) setMenuOpen(false);
  }, [userId]);

  useLayoutEffect(() => {
    const menu = mobileMenu.current;
    if (!failed || !menu) return;
    // The alert shortens the menu. Keep the retry action or the user's next link in view.
    const focused = document.activeElement;
    const action = menu.contains(focused) ? focused : mobileSignOut.current;
    action?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [failed, menuOpen]);

  useEffect(() => {
    if (!menuOpen) return;
    const listeners = new AbortController();
    const { signal } = listeners;
    const desktop = window.matchMedia("(min-width: 64rem)"); // Tailwind lg

    function dismissOutside(event: Event) {
      const target = event.target;
      if (!(target instanceof Node) || menuButton.current?.contains(target) || mobileMenu.current?.contains(target)) return;
      setMenuOpen(false);
    }

    document.addEventListener("keydown", event => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      event.preventDefault();
      setMenuOpen(false);
      menuButton.current?.focus({ preventScroll: true });
    }, { signal });
    // A tap on non-interactive text in WebKit can end without a click.
    document.addEventListener("pointerdown", dismissOutside, { capture: true, signal });
    document.addEventListener("click", dismissOutside, { capture: true, signal });
    document.addEventListener("focusin", dismissOutside, { capture: true, signal });
    desktop.addEventListener("change", event => {
      if (event.matches) setMenuOpen(false);
    }, { signal });
    if (desktop.matches) setMenuOpen(false);
    return () => listeners.abort();
  }, [menuOpen]);

  const normalizedPath = extractLocalePrefix(pathname)?.pathname ?? pathname;

  const navLinks = [
    { href: "/studio", label: t("nav.studio") },
    { href: "/packs", label: t("nav.packs") },
    ...(session?.user && isAdmin
      ? [{ href: "/admin", label: t("nav.admin"), isAdminLink: true }]
      : []),
  ];

  function isActive(href: string) {
    return normalizedPath === href || normalizedPath.startsWith(`${href}/`);
  }

  const signOutProps = {
    ...preventButtonRestore,
    onClick: signOut,
    disabled: pending,
    "aria-busy": pending,
  };
  const signOutLabel = (
    <>
      <span className={pending ? "opacity-0" : undefined}>{t("nav.signOut")}</span>
      {pending && <LoaderCircle aria-hidden="true" className="absolute inset-0 m-auto h-4 w-4 motion-safe:animate-spin" />}
    </>
  );

  return (
    <header className="sticky top-0 z-40 border-b-2 border-[#1E1B2E] bg-[#FFFDF7]/95 backdrop-blur">
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-4 sm:px-6">
        <Link
          href={session?.user ? "/studio" : "/"}
          className="flex shrink-0 items-center gap-2 font-extrabold tracking-tight"
        >
          <img src="/brand-icon.svg" alt="" width={40} height={40} className="h-9 w-9 shrink-0 sm:h-10 sm:w-10" />
          <span className="whitespace-nowrap text-lg font-black text-[#1E1B2E] max-[480px]:sr-only sm:text-xl">{t("brand.name")}</span>
        </Link>

        <nav className="hidden items-center gap-2 text-sm font-bold text-[#1E1B2E] lg:flex" aria-label={t("nav.mainNavigation")}>
          {navLinks.map((item) => {
            const active = isActive(item.href);
            return (
              <Link
                key={item.href}
                href={item.href}
                prefetch={"isAdminLink" in item && item.isAdminLink ? false : undefined}
                aria-current={active ? "page" : undefined}
                className={`inline-flex items-center gap-1 rounded-full border-2 py-1 transition-colors ${
                  isAdmin ? "px-1.5 xl:px-3.5" : "px-3.5"
                } ${
                  active
                    ? "border-[#1E1B2E] bg-[#FFF3C4] font-extrabold text-[#1E1B2E]"
                    : "border-transparent hover:text-[#FF6B6B]"
                }`}
              >
                {"isAdminLink" in item && item.isAdminLink && <Shield className="h-3.5 w-3.5 text-[#E04848]" />}
                {item.label}
              </Link>
            );
          })}
        </nav>

        <div className="flex shrink-0 items-center gap-1.5 whitespace-nowrap sm:gap-3">
          <LocaleSelector disabled={!hydrated} />

          {session?.user ? (
            <div className="flex items-center gap-2">
              <Link
                href="/studio"
                aria-label={`${t("nav.credits")}: ${balance ?? "..."} · ${session.user.name || session.user.email}`}
                className="flex items-center gap-1.5 rounded-full border-2 border-[#1E1B2E] bg-[#FFF3C4] px-2.5 py-1.5 text-xs font-extrabold text-[#1E1B2E] hover:bg-[#FFE891] sm:px-3"
              >
                <Coins className="h-3.5 w-3.5 text-[#FB5607]" />
                <span className="tabular-nums">
                  {balance === null ? "..." : new Intl.NumberFormat(locale).format(balance)}
                  <span className="hidden sm:inline"> {t("nav.credits")}</span>
                </span>
              </Link>
              <button
                type="button"
                {...signOutProps}
                className="relative hidden cursor-pointer rounded-full border-2 border-[#1E1B2E] bg-white px-3 py-1.5 text-xs font-bold enabled:hover:bg-neutral-100 disabled:cursor-wait md:block"
              >
                {signOutLabel}
              </button>
            </div>
          ) : (
            <Link
              href="/auth"
              className="sticker-btn bg-[#E04848] px-4 py-1.5 text-sm font-extrabold text-white"
            >
              {t("nav.signIn")}
            </Link>
          )}

          <button
            ref={menuButton}
            type="button"
            {...preventButtonRestore}
            disabled={!hydrated}
            onClick={() => setMenuOpen((prev) => !prev)}
            aria-controls={menuOpen ? menuId : undefined}
            aria-expanded={menuOpen}
            aria-label={menuOpen ? t("nav.closeMenu") : t("nav.openMenu")}
            className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-full border-2 border-[#1E1B2E] bg-white text-[#1E1B2E] enabled:hover:bg-[#FFF3C4] disabled:cursor-wait disabled:opacity-60 lg:hidden"
          >
            {menuOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
          </button>
        </div>
      </div>

      {failed && (
        <div className="flex items-center justify-center gap-2 bg-[#FFF0F0] px-4 py-1 text-sm font-bold text-[#991B1B]">
          <p role="alert">{t("nav.signOutFailed")}</p>
          <button
            type="button"
            onClick={dismissError}
            aria-label={copy("Dismiss")}
            className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full hover:bg-red-100"
          >
            <X aria-hidden="true" className="h-4 w-4" />
          </button>
        </div>
      )}

      {menuOpen && (
        <nav
          ref={mobileMenu}
          id={menuId}
          aria-label={t("nav.mobileNavigation")}
          onFocus={event => {
            // Firefox can clip a focused action. A tap may still hover after :active ends.
            const action = event.target;
            if (action.matches(":focus-visible") || !action.matches(":active, :hover")) {
              action.scrollIntoView({ block: "nearest", inline: "nearest" });
            }
          }}
          className="absolute inset-x-0 top-full max-h-[calc(100dvh-100%)] scroll-py-1 overflow-y-auto overscroll-contain border-y-2 border-[#1E1B2E] bg-[#FFFDF7] px-4 py-3 lg:hidden"
        >
          <div className="flex flex-col gap-2">
            {navLinks.map((item) => {
              const active = isActive(item.href);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  prefetch={"isAdminLink" in item && item.isAdminLink ? false : undefined}
                  aria-current={active ? "page" : undefined}
                  onClick={() => setMenuOpen(false)}
                  className={`rounded-xl border-2 px-4 py-2.5 text-sm font-extrabold transition-colors ${
                    active
                      ? "border-[#1E1B2E] bg-[#FFF3C4] text-[#1E1B2E]"
                      : "border-transparent bg-white text-[#1E1B2E] hover:border-[#1E1B2E]"
                  }`}
                >
                  {item.label}
                </Link>
              );
            })}
            {session?.user && (
              <button
                ref={mobileSignOut}
                type="button"
                {...signOutProps}
                className="relative rounded-xl border-2 border-[#1E1B2E] bg-white px-4 py-2.5 text-start text-sm font-extrabold disabled:cursor-wait md:hidden"
              >
                {signOutLabel}
              </button>
            )}
          </div>
        </nav>
      )}
    </header>
  );
}
