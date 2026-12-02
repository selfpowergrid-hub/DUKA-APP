"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useProducts, isLowStock } from "@/hooks/use-products";
import { useCategories } from "@/hooks/use-categories";
import { ProductMonogram, Thumb, useProductImages } from "@/components/product-photo";
import { useSession } from "@/components/session-provider";
import { Button, Money, SearchInput } from "@/components/ui";
import { ActionBar } from "@/components/section-tabs";
import { ProductTabs } from "@/components/product-tabs";
import { qty } from "@/lib/format";

export default function ProductsPage() {
  const [search, setSearch] = useState("");
  const [showInactive, setShowInactive] = useState(false);
  const [category, setCategory] = useState<string>("");
  const products = useProducts({ activeOnly: !showInactive });
  const categories = useCategories();
  const photos = useProductImages();
  const { session } = useSession();
  const isOwner = session?.role === "owner";

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (products ?? [])
      .filter((p) => !category || p.category_id === category)
      .filter((p) => !q || p.name.toLowerCase().includes(q));
  }, [products, search, category]);

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 p-4 lg:p-6">
      <div className="flex items-baseline justify-between">
        <h1 className="text-2xl font-bold lg:text-3xl">Products</h1>
        <span className="text-sm text-muted">{filtered.length} items</span>
      </div>

      <ProductTabs current="all" />

      {/* One card for finding and acting: search, the owner's three actions,
          and the category filter. Low stock, Expiry and the batch finder are
          tabs above, not buttons here — they are places, not actions. */}
      <ActionBar>
        <div className="md:min-w-64 md:flex-1">
          <SearchInput value={search} onChange={setSearch} placeholder="Search products" />
        </div>
        {isOwner && (
          <div className="grid grid-cols-2 gap-2 md:flex md:shrink-0">
            <Link href="/products/restock" className="md:w-32">
              <Button variant="neutral" className="w-full">
                Restock
              </Button>
            </Link>
            <Link href="/products/adjust" className="md:w-32">
              <Button variant="neutral" className="w-full">
                Adjust
              </Button>
            </Link>
            <Link href="/products/new" className="col-span-2 md:w-44">
              <Button className="w-full">+ Add product</Button>
            </Link>
          </div>
        )}
        {categories.length > 0 && (
          <div className="-mx-3 flex gap-2 overflow-x-auto px-3 pb-1 md:basis-full lg:mx-0 lg:flex-wrap lg:px-0">
            <FilterChip active={!category} onClick={() => setCategory("")}>
              All
            </FilterChip>
            {categories.map((c) => (
              <FilterChip
                key={c.id}
                active={category === c.id}
                onClick={() => setCategory(category === c.id ? "" : c.id)}
              >
                {c.name}
              </FilterChip>
            ))}
          </div>
        )}

      </ActionBar>

      <ul className="grid grid-cols-1 gap-2 md:grid-cols-2 xl:grid-cols-3">
        {filtered.map((p) => {
          const low = isLowStock(p);
          const row = (
            <div
              className={`flex min-h-16 items-center justify-between gap-3 rounded-2xl border bg-surface px-4 py-3 ${
                p.is_active ? "border-line" : "border-line opacity-50"
              } ${isOwner ? "transition-colors lg:hover:border-brand" : ""}`}
            >
              {/* Every row has an image slot, photo or initial, so names line
                  up down the list and a missing photo is visible as one. */}
              {photos.get(p.id) ? (
                <Thumb
                  src={photos.get(p.id)!}
                  className="h-14 w-14 shrink-0 rounded-xl object-cover"
                />
              ) : (
                <ProductMonogram name={p.name} className="h-14 w-14 shrink-0 rounded-xl text-xl" />
              )}
              <div className="min-w-0 flex-1">
                <div className="truncate font-semibold">{p.name}</div>
                <div className="text-sm text-muted">
                  <Money value={p.selling_price} /> / {p.unit}
                  {!p.is_active && " · inactive"}
                  {isOwner && !photos.get(p.id) && (
                    <span className="font-semibold text-brand-dark"> · Add photo</span>
                  )}
                </div>
              </div>
              {p.track_stock === false ? (
                <div className="shrink-0 text-right text-xs text-muted">not
                  <br />
                  counted
                </div>
              ) : (
                <div className={`tabular shrink-0 text-right ${low ? "text-danger" : "text-ink"}`}>
                  <div className="text-xl font-bold">{qty(p.quantity)}</div>
                  <div className="text-xs text-muted">
                    {p.quantity <= 0 ? "out of stock" : low ? "low" : "in stock"}
                  </div>
                </div>
              )}
            </div>
          );
          return (
            <li key={p.id}>
              {isOwner ? (
                <Link href={`/products/edit?id=${p.id}`} className="block">
                  {row}
                </Link>
              ) : (
                row
              )}
              <Link
                href={`/products/history?id=${p.id}`}
                className="mt-1 inline-flex min-h-12 items-center px-4 text-sm text-muted underline"
              >
                Stock history
              </Link>
            </li>
          );
        })}
      </ul>

      {products && products.length === 0 && (
        <p className="py-8 text-center text-muted">
          No products yet. {isOwner ? "Add your first one above." : "Ask the owner to add stock."}
        </p>
      )}

      <button
        onClick={() => setShowInactive((v) => !v)}
        className="min-h-12 self-start text-sm text-muted underline"
      >
        {showInactive ? "Hide inactive products" : "Show inactive products"}
      </button>
    </div>
  );
}

function FilterChip({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      onClick={onClick}
      className={`min-h-12 shrink-0 rounded-full border px-4 text-base font-semibold whitespace-nowrap ${
        active ? "border-brand bg-brand text-white" : "border-line bg-surface text-muted"
      }`}
    >
      {children}
    </button>
  );
}
