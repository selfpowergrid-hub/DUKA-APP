"use client";

import { useRef, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { db } from "@/lib/db";
import { formatBytes, prepareImage, type PreparedImage } from "@/lib/image";
import { removeProductImage, saveProductImage } from "@/lib/store";
import { Button, Notice } from "@/components/ui";

/**
 * A stored product photo.
 *
 * A plain `<img>`, not `next/image`, and the exception lives here once rather
 * than at every call site. These are `data:` URLs that never touch the network:
 * they are already 256px, already compressed on the device, and must render
 * with the radio off. An image loader would add a network round trip to
 * something that has no network component at all.
 */
export function Thumb({ src, className }: { src: string; className?: string }) {
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={src} alt="" className={className} />;
}

/** One product's photo, live from IndexedDB. Undefined while loading. */
export function useProductImage(productId: string | undefined) {
  return useLiveQuery(
    async () => (productId ? ((await db.product_images.get(productId)) ?? null) : null),
    [productId],
  );
}

/** Every photo the shop has, keyed by product, for rendering a grid of tiles. */
export function useProductImages(): Map<string, string> {
  return (
    useLiveQuery(async () => {
      const rows = await db.product_images.toArray();
      return new Map(rows.map((r) => [r.product_id, r.data]));
    }, []) ?? new Map()
  );
}

/**
 * What a product without a photo shows: its initial on the brand tint.
 *
 * A blank square reads as "image failed to load"; a letter reads as a
 * deliberate placeholder and still helps the eye find the tile.
 */
export function ProductMonogram({
  name,
  className = "",
  tone = "brand",
}: {
  name: string;
  className?: string;
  /**
   * `panel` for a grid of tiles: a brand-tinted square on every tile would
   * read as "already in the cart", which on the till is the brand tint's job.
   */
  tone?: "brand" | "panel";
}) {
  const letter = name.trim().charAt(0).toUpperCase() || "?";
  return (
    <span
      aria-hidden
      className={`flex items-center justify-center font-bold select-none ${
        tone === "panel" ? "bg-panel text-muted" : "bg-brand-soft text-brand-dark"
      } ${className}`}
    >
      {letter}
    </span>
  );
}

/**
 * The photo control itself, with no opinion about where the photo is stored.
 *
 * Two buttons, two inputs. `capture="environment"` opens the rear camera
 * directly on Android — the difference between photographing the shelf and
 * giving up — but it also HIDES the gallery, so a photo the owner already has
 * could never be used. The second input has no `capture` and opens the normal
 * picker. On a laptop both degrade to a file chooser.
 *
 * Compression happens here, before anything is stored — see `lib/image.ts`.
 */
export function PhotoPicker({
  name,
  image,
  onPicked,
  onRemove,
}: {
  /** The product name, for the placeholder while there is no photo. */
  name: string;
  image: { data: string; bytes: number } | null | undefined;
  onPicked: (prepared: PreparedImage) => Promise<void> | void;
  onRemove: () => Promise<void> | void;
}) {
  const cameraRef = useRef<HTMLInputElement>(null);
  const galleryRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onPick(input: HTMLInputElement | null) {
    const file = input?.files?.[0];
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      await onPicked(await prepareImage(file));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not use that photo");
    } finally {
      setBusy(false);
      // Cleared so choosing the SAME file again still fires a change event.
      if (input) input.value = "";
    }
  }

  return (
    <div className="flex items-center gap-4">
      <div className="h-24 w-24 shrink-0 overflow-hidden rounded-2xl border border-line bg-panel shadow-sm">
        {image ? (
          <Thumb src={image.data} className="h-full w-full object-cover" />
        ) : name.trim() ? (
          <ProductMonogram name={name} className="h-full w-full text-4xl" />
        ) : (
          <span className="flex h-full w-full items-center justify-center text-muted">
            <svg
              aria-hidden
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={1.75}
              strokeLinecap="round"
              strokeLinejoin="round"
              className="h-9 w-9"
            >
              <path d="M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z" />
              <circle cx="12" cy="13.5" r="3.5" />
            </svg>
          </span>
        )}
      </div>

      <div className="flex min-w-0 flex-col gap-2">
        <input
          ref={cameraRef}
          type="file"
          accept="image/*"
          capture="environment"
          className="hidden"
          onChange={(e) => onPick(e.currentTarget)}
        />
        <input
          ref={galleryRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(e) => onPick(e.currentTarget)}
        />
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="neutral"
            className="min-h-12 px-3 text-sm"
            disabled={busy}
            onClick={() => cameraRef.current?.click()}
          >
            {busy ? "Working…" : image ? "Retake photo" : "Take photo"}
          </Button>
          <Button
            type="button"
            variant="neutral"
            className="min-h-12 px-3 text-sm"
            disabled={busy}
            onClick={() => galleryRef.current?.click()}
          >
            Choose from gallery
          </Button>
          {image && (
            <Button
              type="button"
              variant="ghost"
              className="min-h-12 px-3 text-sm"
              disabled={busy}
              onClick={() => onRemove()}
            >
              Remove
            </Button>
          )}
        </div>
        <p className="text-sm text-muted">
          {image
            ? `${formatBytes(image.bytes)} — shown on the Sell screen.`
            : "Optional. Helps find the right item fast, especially loose goods."}
        </p>
        {error && <Notice>{error}</Notice>}
      </div>
    </div>
  );
}

/** A saved product's photo: picks straight into IndexedDB and the outbox. */
export function ProductPhoto({ productId, name }: { productId: string; name: string }) {
  const image = useProductImage(productId);
  return (
    <PhotoPicker
      name={name}
      image={image}
      onPicked={async (prepared) => {
        await saveProductImage(productId, prepared);
      }}
      onRemove={() => removeProductImage(productId)}
    />
  );
}
