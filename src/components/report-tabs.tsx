"use client";

import { useLiveQuery } from "dexie-react-hooks";
import { db } from "@/lib/db";
import { SectionTabs } from "./section-tabs";

export type ReportKey =
  | "summary"
  | "sales"
  | "products"
  | "stock"
  | "trading"
  | "purchases"
  | "suppliers"
  | "dispensing"
  | "expenses";

/**
 * The reports, as one row of tabs on every report page.
 *
 * `q` is the chosen period as a query string. It rides on every tab that has a
 * period, so switching from Products to Profit & loss never silently reports a
 * different week from the one on screen. Supplier balances are "as at today"
 * and Expenses keeps its own dates, so they take none.
 */
export function ReportTabs({ current, q }: { current: ReportKey; q?: string }) {
  // Only for a shop that actually dispenses. A duka would never open it, and a
  // permanent tab onto an empty register teaches people to ignore tabs.
  const dispenses = useLiveQuery(() => db.dispensing_records.limit(1).count(), []);
  const p = q ? `?${q}` : "";

  const tabs: Array<{ key: ReportKey; label: string; href: string }> = [
    { key: "summary", label: "Summary", href: `/reports${p}` },
    { key: "sales", label: "Sales", href: `/reports/sales${p}` },
    { key: "products", label: "Products", href: `/reports/products${p}` },
    { key: "stock", label: "Stock ledger", href: `/reports/stock${p}` },
    { key: "trading", label: "Profit & loss", href: `/reports/trading${p}` },
    { key: "purchases", label: "Purchases", href: `/reports/purchases${p}` },
    { key: "suppliers", label: "Supplier balances", href: "/reports/suppliers" },
    { key: "expenses", label: "Expenses", href: "/expenses" },
  ];
  if ((dispenses ?? 0) > 0 || current === "dispensing") {
    tabs.splice(6, 0, { key: "dispensing", label: "Dispensing", href: `/reports/dispensing${p}` });
  }

  return (
    <SectionTabs
      label="Reports"
      className=""
      tabs={tabs.map((t) => ({ ...t, active: t.key === current }))}
    />
  );
}
