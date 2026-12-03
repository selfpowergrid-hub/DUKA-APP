"use client";

import { useEffect, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { useSession } from "@/components/session-provider";
import { db } from "@/lib/db";
import { businessDate, formatClock, formatDay } from "@/lib/format";
import { formatKenyaPhone } from "@/lib/phone";

/**
 * The letterhead every report prints with.
 *
 * A printed page leaves the app. It gets handed to a supplier, kept in a file,
 * shown to a landlord or an inspector, and read weeks later by someone who was
 * not there. On its own a column of figures headed "Products" answers none of
 * the questions such a reader has: whose shop, which days, and when was this
 * printed. So the letterhead is not decoration — it is what makes the page
 * usable once it is off the screen.
 *
 * On paper it carries:
 *
 *   - the SHOP — its initials as a monogram, its name, and the PROPRIETOR's
 *     name, phone and email, so a supplier or an inspector knows whose report
 *     it is and how to reach them. The contacts are the owner's own, so they
 *     print when the owner prints; a cashier's printout (Closing) carries the
 *     shop and the owner's name, never the cashier's number in their place;
 *   - the TITLE, so two reports in a pile can be told apart;
 *   - the PERIOD, because "KES 3,210" means nothing without the days it covers;
 *   - any FILTER ("M-Pesa sales only"), so a part is never read as the whole;
 *   - WHEN (to the minute, taken as Print is pressed) and BY WHOM it was
 *     printed, so a stale copy can be recognised as stale.
 *
 * On screen it is ONE line — "Sales  November 2026 · 1–30 Nov · M-Pesa only" —
 * so the report starts high on the page; the menu already names the shop.
 * Both come from the same props, so paper and screen never disagree.
 *
 * Lines and text only, no filled backgrounds: browsers drop backgrounds when
 * printing unless told otherwise, and a letterhead that depends on them prints
 * as a broken one.
 */
export function ReportHeader({
  title,
  period,
  note,
  className = "",
}: {
  title: string;
  /** Spacing below, for a page that does not space its rows itself (Closing). */
  className?: string;
  /** The days covered — "Last 7 days · 6 to 12 Aug 2026", or a single date. */
  period?: string;
  /** Anything else worth stating on the page itself. */
  note?: string;
}) {
  const { session } = useSession();
  const shop = session?.shop_name ?? "Duka";
  const isOwner = session?.role === "owner";

  // The proprietor: the signed-in owner, or (on a cashier's device) the
  // shop's owner from the staff list.
  const ownerName = useLiveQuery(async () => {
    if (isOwner) return session?.full_name ?? null;
    const owner = (await db.staff.toArray()).find((s) => s.role === "owner");
    return owner?.full_name ?? null;
  }, [isOwner, session?.full_name]);
  const phone = isOwner && session?.phone ? formatKenyaPhone(session.phone) : null;
  const email = isOwner ? session?.email : null;

  // The time as Print is pressed, not as the page was opened hours earlier.
  const [printedAt, setPrintedAt] = useState(() => new Date());
  useEffect(() => {
    const now = () => setPrintedAt(new Date());
    window.addEventListener("beforeprint", now);
    return () => window.removeEventListener("beforeprint", now);
  }, []);
  const clock = formatClock(printedAt.toISOString());

  // "November 2026 · 1 Nov 2026 – 30 Nov 2026" → name, then the dates.
  const [periodName, ...periodRest] = (period ?? "").split(" · ");
  const periodDates = periodRest.join(" · ");

  return (
    <header className={`print:mb-5 ${className}`}>
      {/* ------------------------------------------------ on screen --- */}
      <div className="flex flex-wrap items-baseline gap-x-3 border-b border-line pb-2 print:hidden">
        <h1 className="text-2xl font-bold lg:text-3xl">{title}</h1>
        {(period || note) && (
          <p className="text-sm text-muted">
            {period}
            {period && note && <span aria-hidden> · </span>}
            {note && <span className="font-semibold text-ink">{note}</span>}
          </p>
        )}
      </div>

      {/* ------------------------------------------------- on paper --- */}
      <div className="letterhead hidden text-black print:block">
        <div className="flex items-start justify-between gap-6">
          <div className="flex min-w-0 items-center gap-4">
            <span
              aria-hidden
              className="flex h-[17mm] w-[17mm] shrink-0 items-center justify-center rounded-full border-[2.5pt] border-brand text-[17pt] font-bold tracking-wide text-brand"
            >
              {monogram(shop)}
            </span>
            <div className="min-w-0">
              <p className="text-[20pt] leading-tight font-bold tracking-wide uppercase">{shop}</p>
              {ownerName && <p className="mt-0.5 text-[10pt]">Proprietor: {ownerName}</p>}
              {(phone || email) && (
                <p className="text-[10pt]">
                  {phone && <>Tel {phone}</>}
                  {phone && email && <span className="text-brand"> · </span>}
                  {email}
                </p>
              )}
            </div>
          </div>

          <div className="shrink-0 text-right">
            <p className="text-[8pt] font-semibold tracking-[0.25em] text-brand uppercase">Report</p>
            <p className="text-[16pt] leading-tight font-bold uppercase">{title}</p>
            {periodName && <p className="mt-0.5 text-[10pt] font-semibold">{periodName}</p>}
            {periodDates && <p className="text-[9pt]">{periodDates}</p>}
          </div>
        </div>

        {/* The rule: a bold accent over a hairline, the classic letterhead line. */}
        <div className="mt-3 border-t-[2.5pt] border-brand" />
        <div className="mt-[1.5pt] border-t-[0.75pt] border-black" />

        <div className="mt-1.5 flex items-baseline justify-between gap-4 text-[9pt]">
          <span className="font-semibold">{note ?? ""}</span>
          <span className="shrink-0">
            Printed {formatDay(businessDate(printedAt))} at {clock}
            {session?.full_name ? ` · by ${session.full_name}` : ""}
          </span>
        </div>
      </div>
    </header>
  );
}

/** "Sumihlink Chemist" → "SC"; "Duka ya Mama Njeri" → "DM"; one word → its first two letters. */
export function monogram(name: string): string {
  const words = name
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter(Boolean)
    // "ya", "wa", "la", "of", "the", "and" carry no name.
    .filter((w, i, all) => all.length < 3 || !/^(ya|wa|la|za|cha|of|the|and|&)$/i.test(w));
  if (words.length === 0) return "D";
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}
