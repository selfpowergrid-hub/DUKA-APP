"use client";

import { useEffect, useState } from "react";
import Link from "next/link";

/**
 * A page that does not exist.
 *
 * Addresses are case-sensitive, and people type them the way they say them:
 * /Admin, /Sell, /Reports. Every page in this app has a lowercase address,
 * so a mixed-case one is sent on to its lowercase twin — here, in the browser,
 * because a redirect rule cannot do it (Next matches redirect sources
 * case-insensitively, so "/Admin" would also catch "/admin" and loop).
 */
export default function NotFound() {
  const [tried, setTried] = useState(false);

  useEffect(() => {
    const { pathname, search, hash } = window.location;
    const lower = pathname.toLowerCase();
    if (lower !== pathname) {
      window.location.replace(lower + search + hash);
      return;
    }
    const t = setTimeout(() => setTried(true), 0);
    return () => clearTimeout(t);
  }, []);

  if (!tried) return null;

  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-md flex-col justify-center gap-4 p-6">
      <h1 className="text-2xl font-bold">That page does not exist</h1>
      <p className="text-muted">Check the address, or go back to the till.</p>
      <Link
        href="/sell"
        className="inline-flex min-h-12 items-center justify-center rounded-xl bg-brand px-4 font-semibold text-white"
      >
        Go to the till
      </Link>
    </div>
  );
}
