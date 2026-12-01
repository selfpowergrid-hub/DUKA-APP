"use client";

import { useEffect, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { periodFromParams, periodQuery, previousPeriod, type Period } from "@/lib/reports";
import { ensureHistory, heldFrom, type HistoryState } from "@/lib/sync";

/**
 * The report period lives in the URL, not in component state, so a refresh,
 * the back button, a shared link and every drill-down all report the same
 * days. Changing it replaces the URL rather than pushing, so Back leaves the
 * report instead of stepping through every date the owner tried.
 */
export function usePeriod(
  fallback: "day" | "week" | "month" = "week",
): [Period, (p: Period) => void] {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const period = periodFromParams(params, fallback);
  const setPeriod = (p: Period) => router.replace(`${pathname}?${periodQuery(p)}`, { scroll: false });
  return [period, setPeriod];
}

export type HistoryStatus = HistoryState | "loading";

/**
 * Make sure the records a report needs are on this device, fetching older
 * history when the period reaches past the regular sync window. Reports read
 * live, so their figures fill in by themselves the moment the rows land.
 *
 * `withComparison` also covers the period the report compares against.
 */
export function useHistory(period: Period, withComparison = false): {
  status: HistoryStatus;
  from: string;
} {
  const from = withComparison ? previousPeriod(period).from : period.from;
  const earliest = from < period.from ? from : period.from;
  const [status, setStatus] = useState<HistoryStatus>("ready");

  useEffect(() => {
    let alive = true;
    void (async () => {
      if (earliest >= (await heldFrom())) {
        if (alive) setStatus("ready");
        return;
      }
      if (alive) setStatus("loading");
      const result = await ensureHistory(earliest);
      if (alive) setStatus(result);
    })();
    return () => {
      alive = false;
    };
  }, [earliest]);

  return { status, from: earliest };
}
