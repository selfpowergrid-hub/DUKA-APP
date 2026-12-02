"use client";

import Link from "next/link";
import { useEffect, useRef, type ReactNode } from "react";

/**
 * The pill tabs at the top of a section — Settings, Reports, Products.
 *
 * The active tab is the frame's evergreen with ivory text: the same colour as
 * the sidebar, so a tab reads as "where you are", never as money. That is why
 * this file is one of the few allowed to use the frame colours (see
 * globals.css and test:contrast).
 *
 * One row that scrolls sideways on a phone rather than wrapping into a block
 * of buttons; on a wide screen it simply fits.
 */
export type SectionTab = {
  key: string;
  label: string;
  /** A page of its own (Reports, Products) … */
  href?: string;
  /** … or a panel on this page (Settings). */
  onSelect?: () => void;
  active: boolean;
  /** A count worth seeing before opening the tab — "3" low on stock. */
  count?: number;
  /** The count means something is wrong (stuck work, stock running out). */
  alert?: boolean;
};

export function SectionTabs({ tabs, label }: { tabs: SectionTab[]; label: string }) {
  // On a phone the row scrolls sideways, and the tab you are on can start off
  // the edge ("Profit & loss" is fourth). Centre it — moving only the row,
  // never the page.
  const row = useRef<HTMLElement>(null);
  const activeKey = tabs.find((t) => t.active)?.key;
  useEffect(() => {
    const nav = row.current;
    const el = nav?.querySelector<HTMLElement>("[data-active=\"true\"]");
    if (!nav || !el || nav.scrollWidth <= nav.clientWidth) return;
    nav.scrollLeft = el.offsetLeft - nav.clientWidth / 2 + el.offsetWidth / 2;
  }, [activeKey]);

  return (
    <nav ref={row} aria-label={label} className="no-print relative -mx-4 mb-4 overflow-x-auto px-4 pb-1 sm:mx-0 sm:px-0">
      <ul className="inline-flex min-w-max gap-1 rounded-full border border-line bg-surface p-1 shadow-sm">
        {tabs.map((t) => {
          const cls = `flex min-h-11 items-center gap-2 rounded-full px-4 text-sm font-semibold whitespace-nowrap transition-colors duration-200 ${
            t.active ? "bg-frame text-on-frame shadow-sm" : "text-muted hover:bg-panel hover:text-ink"
          }`;
          const inner = (
            <>
              {t.label}
              {t.count !== undefined && t.count > 0 && (
                <span
                  className={`tabular rounded-full px-2 py-0.5 text-xs font-bold ${
                    t.alert
                      ? "bg-danger text-white"
                      : t.active
                        ? "bg-frame-raised text-on-frame"
                        : "bg-panel text-ink"
                  }`}
                >
                  {t.count}
                </span>
              )}
            </>
          );
          return (
            <li key={t.key} data-active={t.active ? "true" : undefined}>
              {t.href ? (
                <Link href={t.href} aria-current={t.active ? "page" : undefined} className={cls}>
                  {inner}
                </Link>
              ) : (
                <button type="button" aria-pressed={t.active} onClick={t.onSelect} className={cls}>
                  {inner}
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

/**
 * The rounded card that holds a page's search, filters and main actions in
 * one place, rather than three loose rows.
 */
export function ActionBar({ children }: { children: ReactNode }) {
  return (
    <div className="no-print flex flex-col gap-3 rounded-2xl border border-line bg-surface p-3 shadow-sm md:flex-row md:flex-wrap md:items-center">
      {children}
    </div>
  );
}
