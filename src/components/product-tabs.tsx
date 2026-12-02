"use client";

import { useLiveQuery } from "dexie-react-hooks";
import { useProducts, isLowStock } from "@/hooks/use-products";
import { expiringStock } from "@/lib/batches";
import { db } from "@/lib/db";
import { SectionTabs } from "./section-tabs";

export type ProductsKey = "all" | "low" | "expiry" | "batches";

/**
 * The product lists, as one row of tabs: everything, what is running out,
 * and — only for a shop that tracks batches — what is expiring and the batch
 * finder. A duka never sees the last two: an empty screen behind a permanent
 * tab teaches people to ignore tabs.
 */
export function ProductTabs({ current }: { current: ProductsKey }) {
  const products = useProducts();
  const expiring = useLiveQuery(async () => (await expiringStock()).length, []);
  const hasBatches = useLiveQuery(async () => (await db.product_batches.count()) > 0, []);
  const low = (products ?? []).filter((p) => p.is_active && isLowStock(p)).length;

  const tabs = [
    { key: "all", label: "All products", href: "/products" },
    { key: "low", label: "Low stock", href: "/products/low-stock", count: low, alert: low > 0 },
  ];
  if (hasBatches || current === "expiry" || current === "batches") {
    tabs.push(
      { key: "expiry", label: "Expiry", href: "/products/expiry", count: expiring ?? 0, alert: (expiring ?? 0) > 0 },
      { key: "batches", label: "Batches", href: "/products/batches" },
    );
  }

  return <SectionTabs label="Products" tabs={tabs.map((t) => ({ ...t, active: t.key === current }))} />;
}
