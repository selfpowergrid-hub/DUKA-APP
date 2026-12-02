"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { SyncIndicator } from "./sync-indicator";
import { SessionExpiredBanner } from "./session-expired-banner";
import { useSession } from "./session-provider";
import { signOut } from "@/lib/auth";

/**
 * Two layouts, one breakpoint.
 *
 *   < lg   phone and tablet-portrait: thumb-reachable tab bar pinned to the
 *          bottom, because that is where the hand already is.
 *   >= lg  laptop and tablet-landscape: a persistent left rail, because a
 *          bottom bar on a 1400px screen is a long way from anything.
 *
 * The tap targets do not shrink on desktop. A shop counter often has a cheap
 * touchscreen laptop on it, and a 48px target is not wrong with a mouse.
 * Nothing in the shell is under 44px — `test:responsive` checks.
 */

type IconName =
  | "sell"
  | "products"
  | "debts"
  | "closing"
  | "reports"
  | "manage"
  | "help"
  | "signout";

const TABS: Array<{ href: string; label: string; icon: IconName }> = [
  { href: "/sell", label: "Sell", icon: "sell" },
  { href: "/products", label: "Products", icon: "products" },
  { href: "/debts", label: "Debts", icon: "debts" },
  { href: "/closing", label: "Closing", icon: "closing" },
  { href: "/reports", label: "Reports", icon: "reports" },
];

/**
 * Inline stroke icons, so the shell needs no icon package and renders with the
 * radio off. Each one is a label's companion, never its replacement: an icon
 * alone is a guessing game for someone new to the till.
 */
function Icon({ name, className = "h-5 w-5" }: { name: IconName; className?: string }) {
  const paths: Record<IconName, ReactNode> = {
    sell: (
      <>
        <path d="M3 4h2l2.4 11.2a1 1 0 0 0 1 .8h8.9a1 1 0 0 0 1-.8L20 8H6.2" />
        <circle cx="9.5" cy="19.5" r="1.25" />
        <circle cx="17" cy="19.5" r="1.25" />
      </>
    ),
    products: (
      <>
        <path d="M21 8 12 3 3 8v8l9 5 9-5V8z" />
        <path d="m3 8 9 5 9-5" />
        <path d="M12 13v8" />
      </>
    ),
    debts: (
      <>
        <path d="M5 4.5A1.5 1.5 0 0 1 6.5 3H19v15H6.5A1.5 1.5 0 0 0 5 19.5z" />
        <path d="M5 19.5A1.5 1.5 0 0 0 6.5 21H19v-3" />
        <path d="M9 7.5h6M9 11h4" />
      </>
    ),
    closing: (
      <>
        <rect x="2.5" y="6" width="19" height="12" rx="2" />
        <circle cx="12" cy="12" r="2.5" />
        <path d="M6 12h.01M18 12h.01" />
      </>
    ),
    reports: (
      <>
        <path d="M4 4v16h16" />
        <path d="M8 16v-4M12 16V8M16 16v-6" />
      </>
    ),
    manage: (
      <>
        <rect x="4" y="4" width="6.5" height="6.5" rx="1.5" />
        <rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5" />
        <rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5" />
        <rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5" />
      </>
    ),
    help: (
      <>
        <circle cx="12" cy="12" r="9" />
        <path d="M9.6 9.2a2.5 2.5 0 0 1 4.8.9c0 1.7-2.4 2.2-2.4 3.4" />
        <path d="M12 17h.01" />
      </>
    ),
    signout: (
      <>
        <path d="M9 20H5.5A1.5 1.5 0 0 1 4 18.5v-13A1.5 1.5 0 0 1 5.5 4H9" />
        <path d="m15 16 4-4-4-4" />
        <path d="M19 12H9" />
      </>
    ),
  };
  return (
    <svg
      aria-hidden
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`shrink-0 ${className}`}
    >
      {paths[name]}
    </svg>
  );
}

/** Up to two initials, from the name if there is one, else the email. */
function initialsOf(name: string | null | undefined, email: string | null | undefined): string {
  const words = (name ?? "").trim().split(/\s+/).filter(Boolean);
  if (words.length >= 2) return (words[0][0] + words[words.length - 1][0]).toUpperCase();
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (email ?? "?").slice(0, 1).toUpperCase();
}

/** The shop's mark: its initial on the brand colour. */
function ShopMark({ name, className = "h-9 w-9 text-base" }: { name: string; className?: string }) {
  return (
    <span
      aria-hidden
      className={`flex shrink-0 items-center justify-center rounded-xl bg-brand font-bold text-white shadow-sm ${className}`}
    >
      {name.trim().charAt(0).toUpperCase() || "D"}
    </span>
  );
}

function isActive(pathname: string, href: string) {
  const under = (h: string) => pathname === h || pathname.startsWith(`${h}/`);
  // Suppliers and purchases are reached from the control panel, so it stays
  // lit while the owner is inside them.
  if (href === "/manage")
    return under("/manage") || under("/suppliers") || under("/purchases") || under("/activity");
  return under(href);
}

/** Owner-only, and on the desktop rail only — a sixth phone tab would not fit. */
const MANAGE_TAB: { href: string; label: string; icon: IconName } = {
  href: "/manage",
  label: "Manage",
  icon: "manage",
};

export function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { session, refresh } = useSession();
  const [signingOut, setSigningOut] = useState(false);
  const isOwner = session?.role === "owner";
  const shopName = session?.shop_name ?? "Duka Lite";

  const visibleTabs = TABS.filter((t) => {
    if (t.href === "/reports" && !isOwner) return false;
    return true;
  });
  const railTabs = isOwner ? [...visibleTabs, MANAGE_TAB] : visibleTabs;

  async function handleSignOut() {
    setSigningOut(true);
    try {
      await signOut();
      await refresh();
      router.replace("/login");
    } catch (err) {
      setSigningOut(false);
      alert(err instanceof Error ? err.message : "Could not sign out");
    }
  }

  return (
    <div className="min-h-dvh bg-canvas">
      {/* ---------------------------------------------- desktop left rail --- */}
      <aside className="no-print fixed inset-y-0 left-0 z-20 hidden w-60 flex-col border-r border-line bg-panel lg:flex xl:w-64">
        <Link
          href="/settings"
          title="Shop settings"
          className="flex min-h-18 items-center gap-3 border-b border-line px-5 py-3"
        >
          <ShopMark name={shopName} />
          <span className="min-w-0">
            <span className="block truncate text-base leading-tight font-bold">{shopName}</span>
            <span className="block text-xs text-muted">Point of sale</span>
          </span>
        </Link>

        <nav className="flex-1 p-3">
          <p className="px-4 pt-1 pb-2 text-xs font-semibold tracking-wider text-muted uppercase">
            Menu
          </p>
          <ul className="flex flex-col gap-1">
            {railTabs.map((t) => {
              const active = isActive(pathname, t.href);
              return (
                <li key={t.href}>
                  <Link
                    href={t.href}
                    aria-current={active ? "page" : undefined}
                    className={`relative flex min-h-12 items-center gap-3 rounded-xl px-4 text-base font-semibold transition-colors ${
                      active
                        ? "bg-brand-soft text-brand-dark shadow-sm before:absolute before:top-2 before:bottom-2 before:left-0 before:w-1 before:rounded-full before:bg-brand"
                        : "text-muted hover:bg-surface hover:text-ink"
                    }`}
                  >
                    <Icon name={t.icon} />
                    {t.label}
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>

        <div className="flex flex-col gap-1 border-t border-line p-3">
          <SyncIndicator />
          {/* Help is deliberately here rather than in the tab list: it is not
              a place you go to work, it is a place you go when stuck, and it
              must not cost the till a tab. */}
          <Link
            href="/help"
            aria-current={isActive(pathname, "/help") ? "page" : undefined}
            className="flex min-h-11 items-center gap-3 rounded-xl px-4 text-sm font-semibold text-muted transition-colors hover:bg-surface hover:text-ink"
          >
            <Icon name="help" />
            Help
          </Link>

          <div className="mt-2 flex items-center gap-2 rounded-2xl border border-line bg-surface p-2 shadow-sm">
            <Link
              href="/settings"
              title="Settings"
              className="flex min-h-11 min-w-0 flex-1 items-center gap-2.5 rounded-xl px-1 hover:bg-panel"
            >
              <span
                aria-hidden
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-brand-soft text-sm font-bold text-brand-dark"
              >
                {initialsOf(session?.full_name, session?.email)}
              </span>
              <span className="min-w-0">
                <span className="block truncate text-sm leading-tight font-semibold text-ink">
                  {session?.full_name || session?.email}
                </span>
                <span className="block text-xs text-muted capitalize">{session?.role}</span>
              </span>
            </Link>

          </div>
          {/* A word, not just an icon: a visible Sign out was asked for
              explicitly, and a shared till must make it obvious. */}
          <button
            type="button"
            onClick={handleSignOut}
            disabled={signingOut}
            className="flex min-h-11 items-center gap-3 rounded-xl px-4 text-sm font-semibold text-danger transition-colors hover:bg-danger-soft disabled:opacity-50"
          >
            <Icon name="signout" />
            {signingOut ? "Signing out…" : "Sign out"}
          </button>
        </div>
      </aside>

      {/* --------------------------------------------------- content well --- */}
      <div className="print-full flex min-h-dvh flex-col lg:pl-60 xl:pl-64">
        {/* Mobile/tablet header. The rail replaces it on desktop. */}
        <header className="no-print sticky top-0 z-10 border-b border-line bg-surface lg:hidden">
          <div className="mx-auto flex w-full max-w-3xl items-center justify-between gap-2 px-3">
            <Link href="/settings" className="flex min-h-12 min-w-0 items-center gap-2 font-semibold">
              <ShopMark name={shopName} className="h-8 w-8 text-sm" />
              <span className="max-w-[6.5rem] truncate sm:max-w-xs md:max-w-lg">{shopName}</span>
            </Link>
            <span className="flex shrink-0 items-center gap-1">
              <SyncIndicator />
              {/* The header has room for one icon. Owners get the control
                  panel — Help is one tap further, as a tile inside it.
                  Cashiers, who never manage anything, keep Help here. */}
              {isOwner ? (
                <Link
                  href="/manage"
                  aria-label="Manage"
                  aria-current={isActive(pathname, "/manage") ? "page" : undefined}
                  className={`flex h-11 w-11 items-center justify-center rounded-full hover:text-ink ${
                    isActive(pathname, "/manage") ? "bg-brand-soft text-brand-dark" : "text-muted"
                  }`}
                >
                  <Icon name="manage" />
                </Link>
              ) : (
                <Link
                  href="/help"
                  aria-label="Help"
                  className="flex h-11 w-11 items-center justify-center rounded-full text-muted hover:text-ink"
                >
                  <Icon name="help" />
                </Link>
              )}
              <button
                type="button"
                onClick={handleSignOut}
                disabled={signingOut}
                className="flex min-h-11 items-center justify-center rounded-lg bg-danger-soft px-3 text-sm font-semibold whitespace-nowrap text-danger transition-colors hover:bg-danger hover:text-white disabled:opacity-50"
              >
                {signingOut ? "…" : "Sign out"}
              </button>
            </span>
          </div>
        </header>

        <main className="mx-auto w-full max-w-3xl flex-1 pb-28 lg:max-w-none lg:pb-10">
          {/* On every screen: an expired sign-in blocks all sending, and the
              user must be told where they are, not only on Settings. */}
          <SessionExpiredBanner />
          {children}
        </main>
      </div>

      {/* ------------------------------------------ mobile/tablet tab bar --- */}
      <nav className="no-print fixed inset-x-0 bottom-0 z-20 mx-auto max-w-3xl border-t border-line bg-surface shadow-[0_-4px_16px_rgba(20,24,31,0.05)] lg:hidden">
        <ul
          className="grid"
          style={{ gridTemplateColumns: `repeat(${visibleTabs.length}, minmax(0, 1fr))` }}
        >
          {visibleTabs.map((t) => {
            const active = isActive(pathname, t.href);
            return (
              <li key={t.href}>
                <Link
                  href={t.href}
                  aria-current={active ? "page" : undefined}
                  className={`relative flex min-h-16 flex-col items-center justify-center gap-0.5 text-base font-semibold ${
                    active ? "text-brand-dark" : "text-muted"
                  }`}
                >
                  <span
                    aria-hidden
                    className={`absolute top-0 h-0.5 w-10 rounded-full ${active ? "bg-brand" : "bg-transparent"}`}
                  />
                  <span
                    className={`flex h-8 w-12 items-center justify-center rounded-full transition-colors ${
                      active ? "bg-brand-soft" : ""
                    }`}
                  >
                    <Icon name={t.icon} className="h-5 w-5" />
                  </span>
                  <span>{t.label}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
    </div>
  );
}
