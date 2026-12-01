"use client";

import { EXPENSE_SOURCES, type ExpenseSource } from "@/lib/types";
import { money } from "@/lib/format";
import { Notice } from "@/components/ui";

/**
 * "Where did the money come from?" — the question that decides whether the
 * drawer should be lighter tonight. Shared by expenses, purchases and supplier
 * payments so the three ask it identically and mean the same thing by it.
 */
export function PaidFromPicker({
  value,
  onChange,
  amount,
}: {
  value: ExpenseSource;
  onChange: (v: ExpenseSource) => void;
  /** When set, the consequence for tonight's count is spelled out. */
  amount?: number;
}) {
  // A fieldset, not a Field: Field is a <label>, and a label wrapping a group
  // of buttons hands its whole text to the FIRST button as that button's name.
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1 text-base font-medium text-ink">Where did the money come from?</legend>
      <div className="grid gap-2 sm:grid-cols-3">
        {EXPENSE_SOURCES.map((sc) => (
          <button
            key={sc.key}
            type="button"
            onClick={() => onChange(sc.key)}
            aria-pressed={value === sc.key}
            className={`min-h-14 rounded-xl border-2 px-4 py-2 text-left transition-colors ${
              value === sc.key ? "border-brand bg-brand-soft" : "border-line bg-surface hover:border-brand"
            }`}
          >
            <span className="block font-semibold">{sc.label}</span>
            <span className="block text-sm text-muted">{sc.hint}</span>
          </button>
        ))}
      </div>
      {amount != null && amount > 0 && value === "till_cash" && (
        <Notice>
          Tonight&apos;s drawer should be {money(amount)} lighter. Closing already expects that.
        </Notice>
      )}
      {amount != null && amount > 0 && value === "mpesa" && (
        <Notice>Expected M-Pesa at Closing comes down by {money(amount)}.</Notice>
      )}
    </fieldset>
  );
}
