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
  disabled?: boolean;
};

export function SectionTabs({
  tabs,
  label,
  choices = false,
  className = "mb-4",
}: {
  tabs: SectionTab[];
  label: string;
  /** A row of choices on the page (see SegmentBar), not a way to other pages. */
  choices?: boolean;
  className?: string;
}) {
  // On a phone the row scrolls sideways, and the tab you are on can start off
  // the edge ("Profit & loss" is fourth). Centre it — moving only the row,
  // never the page.
  const row = useRef<HTMLElement | null>(null);
  const activeKey = tabs.find((t) => t.active)?.key;
  useEffect(() => {
    const nav = row.current;
    const el = nav?.querySelector<HTMLElement>("[data-active=\"true\"]");
    if (!nav || !el || nav.scrollWidth <= nav.clientWidth) return;
    nav.scrollLeft = el.offsetLeft - nav.clientWidth / 2 + el.offsetWidth / 2;
  }, [activeKey]);

  const Row = choices ? "div" : "nav";
  return (
    <Row
      ref={(el: HTMLElement | null) => {
        row.current = el;
      }}
      aria-label={label}
      role={choices ? "group" : undefined}
      className={`no-print relative -mx-4 max-w-[calc(100%+2rem)] overflow-x-auto px-4 pb-1 sm:mx-0 sm:max-w-full sm:px-0 ${className}`}
    >
      {/* Size and weight on the row too: globals.css gives buttons "font: inherit",
          which outranks a class on the button itself — links and buttons must match. */}
      <ul className="inline-flex min-w-max gap-1 rounded-full border border-line bg-surface p-1 text-sm font-semibold shadow-sm">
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
                <button
                  type="button"
                  aria-pressed={t.active}
                  onClick={t.onSelect}
                  disabled={t.disabled}
                  className={`${cls} disabled:opacity-50`}
                >
                  {inner}
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </Row>
  );
}

/**
 * The same bar for choices made ON the page — the report period, cash or
 * M-Pesa, each sale or day by day — so every row of a report reads as one
 * clean line, the way the tabs above it do.
 */
export function SegmentBar({
  items,
  label,
  className = "",
}: {
  items: Array<Omit<SectionTab, "href">>;
  label: string;
  className?: string;
}) {
  return <SectionTabs tabs={items} label={label} choices className={className} />;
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
