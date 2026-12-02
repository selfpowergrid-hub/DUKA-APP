"use client";

import Link from "next/link";
import { useLiveQuery } from "dexie-react-hooks";
import { db } from "@/lib/db";
import { supplierBalances } from "@/lib/suppliers";
import { useRequireOwner } from "@/components/require-owner";
import { useSyncStatus } from "@/hooks/use-sync-status";
import { money, todayInNairobi } from "@/lib/format";
import type { ReactNode } from "react";

/**
 * The control panel: everything an owner sets up or looks after, in one place,
 * rather than scattered across the tabs a cashier uses to trade.
 *
 * Each tile carries one live number where there is an honest one to show, so
 * the panel answers "is anything wrong?" before a tile is even opened.
 */
export default function ManagePage() {
  const allowed = useRequireOwner();
  const isAdmin = useSyncStatus().account?.is_admin === true;
  const stats = useLiveQuery(async () => {
    const [products, suppliers, balances, customers, today] = await Promise.all([
      db.products.filter((p) => p.is_active).count(),
      db.suppliers.filter((s) => s.is_active).count(),
      supplierBalances(),
      db.customers.filter((c) => c.is_active).count(),
      db.purchases.where("business_date").equals(todayInNairobi()).toArray(),
    ]);
    return {
      products,
      suppliers,
      owed: balances.reduce((t, b) => t + Math.max(b.balance, 0), 0),
      customers,
      boughtToday: today.reduce((t, p) => t + p.total, 0),
    };
  }, []);

  if (!allowed) return null;

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 p-4 lg:p-6">
      <div>
        <h1 className="text-2xl font-bold lg:text-3xl">Manage</h1>
        <p className="text-muted">Set up the shop and look after what it buys and owes.</p>
      </div>

      <Group title="Stock and suppliers">
        <Tile
          href="/purchases/new"
          title="Record a purchase"
          hint="A delivery from a supplier, with its invoice"
          stat={stats && stats.boughtToday > 0 ? `${money(stats.boughtToday)} today` : undefined}
          primary
        />
        <Tile
          href="/suppliers"
          title="Suppliers"
          hint="Who you buy from, and what you owe them"
          stat={stats ? (stats.owed > 0 ? `${money(stats.owed)} owed` : `${stats.suppliers} active`) : undefined}
        />
        <Tile
          href="/products"
          title="Products"
          hint="Prices, photos, categories, units"
          stat={stats ? `${stats.products} active` : undefined}
        />
        <Tile
          href="/suppliers"
          title="Return goods / credit note"
          hint="Pick the supplier, then Return goods"
        />
        <Tile href="/products/restock" title="Quick restock" hint="One product in, no supplier needed" />
        <Tile href="/products/adjust" title="Adjust stock" hint="Recounts, damage, loss" />
        <Tile href="/products/batches" title="Batches & expiry" hint="Find a batch, see what expires" />
      </Group>

      <Group title="Money">
        <Tile
          href="/debts"
          title="Customers & debts"
          hint="Who owes the shop"
          stat={stats ? `${stats.customers} customers` : undefined}
        />
        <Tile href="/expenses" title="Expenses" hint="Rent, wages, transport" />
        <Tile href="/closing" title="Closing" hint="Count the drawer" />
      </Group>

      <Group title="Reports">
        <Tile href="/reports/purchases" title="Purchases report" hint="What came in, from whom, how it was paid" />
        <Tile href="/reports/suppliers" title="Supplier balances" hint="What the shop owes, and how old it is" />
        <Tile href="/reports" title="All reports" hint="Sales, profit, stock" />
      </Group>

      <Group title="Shop">
        <Tile href="/settings" title="Settings & staff" hint="Cashiers, reminders, backups" />
        <Tile href="/activity" title="Activity log" hint="Price and staff changes, unsent work given up on" />
        <Tile href="/help" title="Help" hint="How everything works" />
        {isAdmin && <Tile href="/admin" title="Admin" hint="Every client, plans, pausing" primary />}
      </Group>
    </div>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h2 className="mb-2 text-xs font-semibold tracking-wider text-muted uppercase">{title}</h2>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{children}</div>
    </section>
  );
}

function Tile({
  href,
  title,
  hint,
  stat,
  primary,
}: {
  href: string;
  title: string;
  hint: string;
  stat?: string;
  primary?: boolean;
}) {
  return (
    <Link
      href={href}
      className={`group flex min-h-20 items-center justify-between gap-3 rounded-2xl border p-4 shadow-sm transition-all lg:hover:-translate-y-0.5 lg:hover:shadow-md ${
        primary ? "border-brand bg-brand-soft" : "border-line bg-surface lg:hover:border-brand"
      }`}
    >
      <span className="min-w-0">
        <span className={`block font-bold ${primary ? "text-brand-dark" : ""}`}>{title}</span>
        <span className="block text-sm text-muted">{hint}</span>
      </span>
      <span className="flex shrink-0 items-center gap-2">
        {stat && (
          <span className="tabular rounded-full bg-panel px-2.5 py-1 text-xs font-semibold text-muted">
            {stat}
          </span>
        )}
        <span aria-hidden className="text-xl text-muted transition-transform group-hover:translate-x-0.5">
          ›
        </span>
      </span>
    </Link>
  );
}
