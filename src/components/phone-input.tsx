"use client";

import type { InputHTMLAttributes } from "react";
import { toKenyaE164 } from "@/lib/phone";

/**
 * A Kenyan phone number: "+254" fixed in front, the nine digits typed after it.
 *
 * `value` and `onChange` deal in those nine digits only. Paste or type it any
 * way — 0712 345 678, 254712345678, +254 712… — and it lands as 712345678; the
 * caller adds the +254 (or uses toKenyaE164) when saving.
 */
export function PhoneInput({
  value,
  onChange,
  className = "",
  ...props
}: Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "type"> & {
  value: string;
  onChange: (nineDigits: string) => void;
}) {
  function take(raw: string) {
    const full = toKenyaE164(raw);
    if (full) return onChange(full.slice(4));
    // Still typing: digits only, a leading 0 or 254 dropped, nine at most.
    let d = raw.replace(/\D/g, "");
    if (d.startsWith("254") && d.length > 9) d = d.slice(3);
    d = d.replace(/^0+/, "");
    onChange(d.slice(0, 9));
  }

  return (
    <div
      className={`flex min-h-12 w-full items-center rounded-xl border border-field-line bg-field transition-colors duration-150 hover:border-muted/60 focus-within:border-brand focus-within:bg-surface focus-within:ring-2 focus-within:ring-brand/25 ${className}`}
    >
      <span aria-hidden className="tabular border-r border-field-line px-3 text-base font-semibold text-ink">
        +254
      </span>
      <input
        {...props}
        type="tel"
        inputMode="numeric"
        autoComplete="tel-national"
        placeholder="712 345 678"
        value={value}
        onChange={(e) => take(e.target.value)}
        className="tabular min-h-12 w-full min-w-0 bg-transparent px-3 text-base text-ink outline-none placeholder:text-muted"
      />
    </div>
  );
}
