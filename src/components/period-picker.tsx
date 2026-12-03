"use client";

import { useState } from "react";
import {
  allTime,
  buildPeriod,
  calendarMonth,
  MAX_RANGE_DAYS,
  periodBetween,
  shiftDate,
  type Period,
} from "@/lib/reports";
import { formatDay, todayInNairobi } from "@/lib/format";
import { firstSaleDate } from "@/lib/sales-report";
import { Button, FIELD, Notice } from "@/components/ui";
import type { HistoryStatus } from "@/hooks/use-period";

/**
 * Choose the days a report covers.
 *
 * The everyday questions are one tap — today, yesterday, this week, this
 * month, last month. Anything else is a named month ("August 2026") or a
 * from–to range, behind "Choose dates" so the common case stays uncluttered.
 */
export function PeriodPicker({
  period,
  onChange,
  allowAll = false,
}: {
  period: Period;
  onChange: (p: Period) => void;
  /** Offer "All time" (the Sales report): from the shop's first sale to today. */
  allowAll?: boolean;
}) {
  const today = todayInNairobi();
  const thisMonth = today.slice(0, 7);
  const lastMonth = shiftDate(`${thisMonth}-01`, -1).slice(0, 7);

  const presets: Array<{ key: string; label: string; make: () => Period }> = [
    { key: "today", label: "Today", make: () => buildPeriod("day", today) },
    { key: "yesterday", label: "Yesterday", make: () => buildPeriod("day", shiftDate(today, -1)) },
    { key: "week", label: "Last 7 days", make: () => buildPeriod("week", today) },
    { key: "month", label: "Last 30 days", make: () => buildPeriod("month", today) },
    { key: "this_month", label: "This month", make: () => calendarMonth(thisMonth) },
    { key: "last_month", label: "Last month", make: () => calendarMonth(lastMonth) },
  ];
  const same = (a: Period, b: Period) => a.kind === b.kind && a.from === b.from && a.to === b.to;
  const active = period.kind === "all" ? "all" : presets.find((p) => same(p.make(), period))?.key;
  const [finding, setFinding] = useState(false);

  async function chooseAll() {
    setError(null);
    setFinding(true);
    try {
      const first = await firstSaleDate();
      onChange(allTime(first ?? today, today));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not find your first sale.");
      setOpen(true);
    } finally {
      setFinding(false);
    }
  }

  const [open, setOpen] = useState(!active);
  const [month, setMonth] = useState(period.kind === "calendar_month" ? period.from.slice(0, 7) : "");
  const [from, setFrom] = useState(period.from);
  const [to, setTo] = useState(period.to);
  const [error, setError] = useState<string | null>(null);

  function applyRange() {
    if (!from || !to) return setError("Choose both dates.");
    if (from > today || to > today) return setError("Dates cannot be in the future.");
    const [a, b] = from <= to ? [from, to] : [to, from];
    const days = Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000) + 1;
    if (days > MAX_RANGE_DAYS) return setError("Choose a range of a year or less.");
    setError(null);
    onChange(periodBetween(a, b));
  }

  return (
    <div className="no-print mb-4 flex flex-col gap-3">
      {/* One scrolling row on a phone, so the choices never push the report
          off the screen; wrapped on anything wider. */}
      <div
        className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 sm:mx-0 sm:flex-wrap sm:px-0 [&>button]:shrink-0 [&>button]:whitespace-nowrap"
        role="group"
        aria-label="Report period"
      >
        {presets.map((p) => (
          <button
            key={p.key}
            type="button"
            aria-pressed={active === p.key}
            onClick={() => {
              setError(null);
              onChange(p.make());
            }}
            className={`min-h-12 rounded-full border px-4 text-sm font-semibold shadow-sm transition-colors ${
              active === p.key
                ? "border-brand bg-brand text-white"
                : "border-line bg-surface text-ink hover:border-brand"
            }`}
          >
            {p.label}
          </button>
        ))}
        {allowAll && (
          <button
            type="button"
            aria-pressed={active === "all"}
            onClick={chooseAll}
            disabled={finding}
            className={`min-h-12 rounded-full border px-4 text-sm font-semibold shadow-sm transition-colors ${
              active === "all"
                ? "border-brand bg-brand text-white"
                : "border-line bg-surface text-ink hover:border-brand"
            }`}
          >
            {finding ? "Finding…" : "All time"}
          </button>
        )}
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
          className={`min-h-12 rounded-full border px-4 text-sm font-semibold shadow-sm transition-colors ${
            !active ? "border-brand bg-brand-soft text-brand-dark" : "border-line bg-surface text-ink hover:border-brand"
          }`}
        >
          {open ? "Hide dates" : "Choose dates…"}
        </button>
      </div>

      {open && (
        <div className="grid gap-3 rounded-2xl border border-line bg-surface p-4 shadow-sm md:grid-cols-[1fr_2fr]">
          <label className="flex flex-col gap-1">
            <span className="text-sm font-semibold">A whole month</span>
            <input
              type="month"
              value={month}
              max={thisMonth}
              onChange={(e) => {
                setMonth(e.target.value);
                if (e.target.value) {
                  setError(null);
                  onChange(calendarMonth(e.target.value));
                }
              }}
              className={`min-h-12 px-4 ${FIELD}`}
            />
          </label>
          <div className="flex flex-col gap-1">
            <span className="text-sm font-semibold">Or any dates</span>
            <div className="flex flex-wrap items-end gap-2">
              <label className="flex min-w-36 flex-1 flex-col gap-1">
                <span className="text-xs text-muted">From</span>
                <input
                  type="date"
                  value={from}
                  max={today}
                  onChange={(e) => setFrom(e.target.value)}
                  className={`min-h-12 px-3 ${FIELD}`}
                />
              </label>
              <label className="flex min-w-36 flex-1 flex-col gap-1">
                <span className="text-xs text-muted">To</span>
                <input
                  type="date"
                  value={to}
                  max={today}
                  onChange={(e) => setTo(e.target.value)}
                  className={`min-h-12 px-3 ${FIELD}`}
                />
              </label>
              <Button type="button" onClick={applyRange} className="min-w-28">
                Show
              </Button>
            </div>
          </div>
          {error && (
            <div className="md:col-span-2">
              <Notice>{error}</Notice>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Says what is happening when a report reaches past the days this phone keeps.
 * A report must never show a partial history as if it were the whole one.
 */
export function HistoryNotice({ status, from }: { status: HistoryStatus; from: string }) {
  if (status === "ready") return null;
  const text =
    status === "loading"
      ? `Fetching older records from ${formatDay(from)}… the figures below fill in as they arrive.`
      : status === "offline"
        ? `This phone keeps the last two months. Records from ${formatDay(from)} need the internet — connect and the figures below will complete themselves. Until then they are NOT the full picture.`
        : status === "signed_out"
          ? "Older records need you to sign in again (see the top of the screen). Until then the figures below are NOT the full picture."
          : "Could not fetch the older records. The figures below may be incomplete — try again in a moment.";
  return (
    <div className="no-print mb-4">
      <Notice tone="warn">{text}</Notice>
    </div>
  );
}
