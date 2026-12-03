"use client";

import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  billingSummary,
  getSettings,
  listUsers,
  setSetting,
  changeAdminPassword,
  type AdminUser,
  type BillingSummary,
} from "@/lib/admin";
import { billingState, payCode, standingName, type BillingKind } from "@/lib/billing";
import { PricingEditor } from "@/components/admin-pricing";
import { MpesaInbox, MpesaSettings } from "@/components/admin-mpesa";
import { isMissingMigration } from "@/lib/sync";
import { formatDay, money, todayInNairobi } from "@/lib/format";
import { formatKenyaPhone, toKenyaE164, localPart } from "@/lib/phone";
import { SectionTabs, ActionBar } from "@/components/section-tabs";
import { PhoneInput } from "@/components/phone-input";
import { Button, FIELD, Field, Input, Notice, PasswordInput, SearchInput, Spinner } from "@/components/ui";
import { StatusBadge } from "@/components/admin-status-badge";

/**
 * The provider's console (migration 0023): every person using Duka Lite, in
 * one list, each opening onto their shop. Only platform admins get anything
 * back — the database refuses everyone else, whatever this page shows.
 *
 * Online only, and nothing here is kept on the phone: it is every client's
 * people, and this device must not hold them.
 */
export default function AdminPage() {
  return (
    <Suspense fallback={<div className="p-4 text-muted">Loading…</div>}>
      <AdminScreen />
    </Suspense>
  );
}

type Filter = "all" | "active" | "paused" | "off" | "owners" | "noshop" | "trial" | "due" | "overdue";

function AdminScreen() {
  const params = useSearchParams();
  const router = useRouter();
  const tab = params.get("tab") === "settings" ? "settings" : "people";

  // Who may be here is decided by app/admin/layout.tsx (and, for every
  // function, by the database). This page only shows.
  const tabs = [
    { key: "people", label: "Clients & people", active: tab === "people", onSelect: () => router.replace("/admin", { scroll: false }) },
    { key: "settings", label: "Settings", active: tab === "settings", onSelect: () => router.replace("/admin?tab=settings", { scroll: false }) },
  ];

  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-4 p-4 lg:p-6">
      <div>
        <h1 className="text-2xl font-bold lg:text-3xl">Clients</h1>
        <p className="text-muted">Every client of Duka Lite, and everyone who signs in for them.</p>
      </div>
      <SectionTabs label="Admin" tabs={tabs} />
      {tab === "people" ? (
        <People />
      ) : (
        <div className="flex flex-col gap-4">
          <PricingEditor />
          <MpesaSettings />
          <ProviderSettings />
          <ChangePassword />
        </div>
      )}
    </div>
  );
}

/** The admin's own password. Supabase enforces its minimum length too. */
function ChangePassword() {
  const [pw, setPw] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setMsg(null);
    if (pw !== again) {
      setError("The two passwords are not the same.");
      return;
    }
    setBusy(true);
    try {
      await changeAdminPassword(pw);
      setMsg("Password changed. Use the new one next time you sign in.");
      setPw("");
      setAgain("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not change it");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save} className="flex max-w-2xl flex-col gap-4 rounded-2xl border border-line bg-surface p-4 shadow-sm sm:p-6">
      <div>
        <h2 className="text-lg font-bold">Change your admin password</h2>
        <p className="text-sm text-muted">
          This account can see every client, pause shops and set anyone&apos;s password. Use a long
          password nobody could guess, and keep it to yourself.
        </p>
      </div>
      <Field label="New password" hint="At least 8 characters; longer is better.">
        <PasswordInput value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="new-password" required />
      </Field>
      <Field label="New password again">
        <PasswordInput value={again} onChange={(e) => setAgain(e.target.value)} autoComplete="new-password" required />
      </Field>
      {error && <Notice>{error}</Notice>}
      {msg && <Notice tone="cash">{msg}</Notice>}
      <Button type="submit" disabled={busy || pw.length < 8} className="sm:w-48">
        {busy ? <Spinner /> : "Change password"}
      </Button>
    </form>
  );
}

function People() {
  const [users, setUsers] = useState<AdminUser[] | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "offline" | "missing" | "denied" | "error">("loading");
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [loadedAt, setLoadedAt] = useState(0);
  const [billing, setBilling] = useState<BillingSummary | null>(null);
  // Where each row's shop stands on its plan: trial, due, overdue…
  const stateOf = useCallback(
    (u: AdminUser) => {
      if (!u.shop_id) return null;
      return billingState({
        planCode: u.plan_code,
        status: u.sub_status,
        periodEnd: u.period_end,
        today: billing?.today ?? todayInNairobi(),
        graceDays: billing?.grace_days ?? null,
      });
    },
    [billing],
  );

  const load = useCallback(async () => {
    if (typeof navigator !== "undefined" && !navigator.onLine) return setState("offline");
    try {
      const [u, b] = await Promise.all([listUsers(), billingSummary().catch(() => null)]);
      setUsers(u);
      setBilling(b);
      setLoadedAt(Date.now());
      setState("ready");
    } catch (err) {
      const m = err instanceof Error ? err.message : "";
      setState(isMissingMigration(m) ? "missing" : /provider's admins/.test(m) ? "denied" : "error");
    }
  }, []);
  useEffect(() => {
    const t = setTimeout(load, 0);
    return () => clearTimeout(t);
  }, [load]);

  const shops = useMemo(() => {
    const map = new Map<string, { status: string; created: string }>();
    for (const u of users ?? []) {
      if (!u.shop_id || !u.shop_status) continue;
      const prev = map.get(u.shop_id);
      // Paused for not paying (0028) counts as paused.
      const status = stateOf(u)?.kind === "lapsed" ? "paused" : u.shop_status;
      if (!prev || u.joined_at < prev.created) map.set(u.shop_id, { status, created: u.joined_at });
    }
    return [...map.values()];
  }, [users, stateOf]);

  // Every shop once, by name — for matching an M-Pesa payment to one.
  const shopOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const u of users ?? []) if (u.shop_id && u.shop_name && !map.has(u.shop_id)) map.set(u.shop_id, u.shop_name);
    return [...map].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
  }, [users]);

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    const digits = q.replace(/\D/g, "");
    return (users ?? []).filter((u) => {
      const lapsed = stateOf(u)?.kind === "lapsed";
      if (filter === "active" && !(u.shop_status === "active" && u.user_active && !lapsed)) return false;
      if (filter === "paused" && u.shop_status !== "paused" && !lapsed) return false;
      if (filter === "off" && (u.user_active || !u.shop_id)) return false;
      if (filter === "noshop" && u.shop_id) return false;
      if (filter === "owners" && u.role !== "owner") return false;
      if (filter === "trial" && stateOf(u)?.kind !== "trial") return false;
      if (filter === "due" && stateOf(u)?.kind !== "due") return false;
      if (filter === "overdue" && stateOf(u)?.kind !== "overdue" && !lapsed) return false;
      if (!q) return true;
      return (
        (u.full_name ?? "").toLowerCase().includes(q) ||
        (u.email ?? "").toLowerCase().includes(q) ||
        (u.shop_name ?? "").toLowerCase().includes(q) ||
        (u.shop_id !== null && q.length >= 4 && payCode(u.shop_id).toLowerCase().includes(q)) ||
        (digits.length >= 3 && (u.phone ?? "").includes(digits.replace(/^0/, "")))
      );
    });
  }, [users, search, filter, stateOf]);

  if (state === "offline") return <Notice tone="warn">The admin needs the internet. Connect and open it again.</Notice>;
  if (state === "missing")
    return (
      <Notice tone="warn">
        The database needs an update first: run supabase/migrations/0023_platform_admin.sql, then add
        yourself as an admin (the last lines of that file say how).
      </Notice>
    );
  if (state === "denied")
    return <Notice tone="warn">This account is not one of the provider&apos;s admins. See the end of 0023_platform_admin.sql.</Notice>;
  if (state === "error") return <Notice>Could not load the list. Try again in a moment.</Notice>;
  if (state === "loading" || !users)
    return (
      <div className="flex justify-center p-8 text-muted">
        <Spinner />
      </div>
    );

  const monthAgo = new Date(loadedAt - 30 * 86_400_000).toISOString();
  const tiles = [
    { label: "Clients (shops)", value: shops.length },
    { label: "Active", value: shops.filter((s) => s.status === "active").length },
    { label: "Paused", value: shops.filter((s) => s.status === "paused").length, alert: true },
    { label: "Accounts", value: users.length },
    { label: "New this month", value: shops.filter((s) => s.created >= monthAgo).length },
  ];
  const FILTERS: Array<[Filter, string]> = [
    ["all", "Everyone"],
    ["active", "Active"],
    ["paused", "Paused shops"],
    ["off", "Switched off"],
    ["owners", "Owners only"],
    ["noshop", "No shop yet"],
    ...(billing
      ? ([
          ["trial", "On trial"],
          ["due", "Due soon"],
          ["overdue", "Overdue"],
        ] as Array<[Filter, string]>)
      : []),
  ];
  const billingTiles = billing
    ? [
        { label: "Income this month", value: money(Number(billing.income_this_month)), sub: `${billing.payments_this_month} ${billing.payments_this_month === 1 ? "payment" : "payments"} · last month ${money(Number(billing.income_last_month))}` },
        { label: "On trial", value: String(billing.trialing), filter: "trial" as Filter },
        { label: "Due in 7 days", value: String(billing.due_soon), filter: "due" as Filter, warn: billing.due_soon > 0 },
        {
          label: "Overdue",
          value: String(billing.overdue),
          filter: "overdue" as Filter,
          alert: billing.overdue > 0,
          sub: billing.unpaid_paused ? `${billing.unpaid_paused} paused for not paying` : undefined,
        },
      ]
    : [];

  return (
    <>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {tiles.map((t) => (
          <div key={t.label} className="rounded-2xl border border-line bg-surface p-4 shadow-sm">
            <p className="text-sm text-muted">{t.label}</p>
            <p className={`tabular text-3xl font-bold ${t.alert && t.value > 0 ? "text-danger" : ""}`}>{t.value}</p>
          </div>
        ))}
      </div>

      {billingTiles.length > 0 && (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {billingTiles.map((t) => {
            const body = (
              <>
                <p className="text-sm text-muted">{t.label}</p>
                <p className={`tabular text-2xl font-bold sm:text-3xl ${t.alert ? "text-danger" : t.warn ? "text-warn" : ""}`}>{t.value}</p>
                {t.sub && <p className="text-xs text-muted">{t.sub}</p>}
              </>
            );
            return t.filter ? (
              <button
                key={t.label}
                type="button"
                onClick={() => setFilter(filter === t.filter ? "all" : t.filter!)}
                aria-pressed={filter === t.filter}
                className={`rounded-2xl border bg-surface p-4 text-left shadow-sm transition-colors hover:border-brand ${filter === t.filter ? "border-brand" : "border-line"}`}
              >
                {body}
              </button>
            ) : (
              <div key={t.label} className="col-span-2 rounded-2xl border border-line bg-surface p-4 shadow-sm lg:col-span-1">
                {body}
              </div>
            );
          })}
        </div>
      )}

      <MpesaInbox shops={shopOptions} onApplied={load} />

      <ActionBar>
        <div className="md:min-w-72 md:flex-1">
          <SearchInput value={search} onChange={setSearch} placeholder="Search name, email, phone, shop or pay code" />
        </div>
        <div className="-mx-3 flex gap-2 overflow-x-auto px-3 pb-1 md:mx-0 md:px-0">
          {FILTERS.map(([key, label]) => (
            <button
              key={key}
              type="button"
              aria-pressed={filter === key}
              onClick={() => setFilter(key)}
              className={`min-h-11 shrink-0 rounded-full border px-4 text-sm font-semibold whitespace-nowrap transition-colors ${
                filter === key ? "border-brand bg-brand text-white" : "border-line bg-surface text-ink hover:border-brand"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </ActionBar>

      <p className="text-sm text-muted">
        {rows.length} of {users.length} accounts · tap anyone to open their shop
      </p>

      {/* Wide screens: a table. Phones: one card per person. */}
      <div className="hidden overflow-hidden rounded-2xl border border-line bg-surface shadow-sm lg:block">
        <table className="w-full text-left text-sm">
          <thead className="bg-panel text-xs tracking-wider text-muted uppercase">
            <tr>
              <th className="px-4 py-3">Name</th>
              <th className="px-4 py-3">Email</th>
              <th className="px-4 py-3">Phone</th>
              <th className="px-4 py-3">Shop</th>
              <th className="px-4 py-3">Status</th>
              <th className="px-4 py-3">Plan</th>
              <th className="px-4 py-3">Last sign-in</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {rows.map((u) => (
              <tr key={u.user_id} className="transition-colors hover:bg-panel/60">
                <td className="px-4 py-1">
                  <Link
                    href={linkFor(u)}
                    className="flex min-h-11 flex-col justify-center hover:underline"
                  >
                    <span className="font-semibold">{u.full_name || "—"}</span>
                    <span className="block text-xs text-muted">{roleWord(u.role)}</span>
                  </Link>
                </td>
                <td className="px-4 py-3 break-all">{u.email}</td>
                <td className="tabular px-4 py-3 whitespace-nowrap">{u.phone ? formatKenyaPhone(u.phone) : "—"}</td>
                <td className="px-4 py-3">{u.shop_name ?? <span className="text-muted">No shop yet</span>}</td>
                <td className="px-4 py-3">
                  <StatusBadge user={u} lapsed={stateOf(u)?.kind === "lapsed"} />
                </td>
                <td className="px-4 py-3">
                  <PlanCell u={u} state={stateOf(u)} />
                </td>
                <td className="px-4 py-3 whitespace-nowrap text-muted">
                  {u.last_sign_in_at ? formatDay(u.last_sign_in_at.slice(0, 10)) : "Never"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <ul className="flex flex-col gap-2 lg:hidden">
        {rows.map((u) => (
          <li key={u.user_id}>
            <Link
              href={linkFor(u)}
              className="flex flex-col gap-1 rounded-2xl border border-line bg-surface p-4 shadow-sm"
            >
              <span className="flex items-start justify-between gap-2">
                <span className="min-w-0">
                  <span className="block truncate font-semibold">{u.full_name || u.email}</span>
                  <span className="block truncate text-sm text-muted">{u.email}</span>
                </span>
                <StatusBadge user={u} lapsed={stateOf(u)?.kind === "lapsed"} />
              </span>
              <span className="text-sm text-muted">
                {u.shop_name ?? "No shop yet"} · {roleWord(u.role)}
                {u.phone ? ` · ${formatKenyaPhone(u.phone)}` : ""}
              </span>
              {u.shop_id && (
                <span className="text-sm">
                  <PlanCell u={u} state={stateOf(u)} inline />
                </span>
              )}
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}

const KIND_TONE: Record<BillingKind, string> = {
  free: "text-muted",
  trial: "text-ink",
  paid: "text-cash-dark",
  due: "text-warn",
  overdue: "text-danger font-semibold",
  lapsed: "text-danger font-semibold",
  cancelled: "text-muted",
  unset: "text-muted",
};

/** The plan's name and where the shop stands on it: "Biashara · Due in 3 days". */
function PlanCell({
  u,
  state,
  inline,
}: {
  u: AdminUser;
  state: ReturnType<typeof billingState> | null;
  inline?: boolean;
}) {
  if (!u.shop_id) return <span className="text-muted">—</span>;
  const name = standingName(u.plan_code);
  const line = state && state.kind !== "free" ? state.label : null;
  if (inline)
    return (
      <>
        <span className="text-muted">{name}</span>
        {line && <span className={KIND_TONE[state!.kind]}> · {line}</span>}
      </>
    );
  return (
    <span className="flex flex-col">
      <span>{name}</span>
      {line && <span className={`text-xs ${KIND_TONE[state!.kind]}`}>{line}</span>}
    </span>
  );
}

/** Where a row opens: its shop, or — for an account in no shop — the person. */
function linkFor(u: AdminUser) {
  return u.shop_id ? `/admin/client?shop=${u.shop_id}&user=${u.user_id}` : `/admin/client?user=${u.user_id}`;
}

function roleWord(role: AdminUser["role"]) {
  return role === "owner" ? "Owner" : role === "attendant" ? "Cashier" : "Not in a shop";
}

function ProviderSettings() {
  const [values, setValues] = useState<Record<string, string> | null>(null);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [paybill, setPaybill] = useState("");
  const [till, setTill] = useState("");
  const [payNote, setPayNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const t = setTimeout(async () => {
      try {
        const s = await getSettings();
        setValues(s as Record<string, string>);
        setName(s.provider_name ?? "");
        setPhone(localPart(s.support_phone));
        setEmail(s.support_email ?? "");
        setPaybill(s.pay_paybill ?? "");
        setTill(s.pay_till ?? "");
        setPayNote(s.pay_note ?? "");
      } catch (err) {
        setError(err instanceof Error ? err.message : "Could not load");
      }
    }, 0);
    return () => clearTimeout(t);
  }, []);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setMsg(null);
    try {
      const fullPhone = phone ? toKenyaE164(`+254${phone}`) : "";
      if (fullPhone === null) throw new Error("Enter the phone as +254 and nine digits.");
      await setSetting("provider_name", name);
      await setSetting("support_phone", fullPhone);
      await setSetting("support_email", email);
      for (const [label, v] of [["The Paybill number", paybill], ["The Till number", till]] as const) {
        if (v && !/^d{5,8}$/.test(v)) throw new Error(`${label} is 5 to 8 digits.`);
      }
      await setSetting("pay_paybill", paybill);
      await setSetting("pay_till", till);
      await setSetting("pay_note", payNote);
      setMsg("Saved. Clients see these when they pay, and a paused shop sees who to call.");
    } catch (err) {
      const m = err instanceof Error ? err.message : "";
      setError(
        /check constraint|platform_settings_key/i.test(m)
          ? "Your contact details are saved. To save how clients pay, first run supabase/migrations/0028_billing_enforcement.sql."
          : m || "Could not save",
      );
    } finally {
      setBusy(false);
    }
  }

  if (!values && !error)
    return (
      <div className="flex justify-center p-8 text-muted">
        <Spinner />
      </div>
    );

  return (
    <form onSubmit={save} className="flex max-w-2xl flex-col gap-4 rounded-2xl border border-line bg-surface p-4 shadow-sm sm:p-6">
      <div>
        <h2 className="text-lg font-bold">Your contact details</h2>
        <p className="text-sm text-muted">
          What clients are shown: who to call, and how to pay you. A paused shop sees them too.
        </p>
      </div>
      <Field label="Business name" hint="How clients know you — for example LogiQ.">
        <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} />
      </Field>
      <Field label="Support phone">
        <PhoneInput value={phone} onChange={setPhone} />
      </Field>
      <Field label="Support email">
        <Input type="email" inputMode="email" value={email} onChange={(e) => setEmail(e.target.value)} maxLength={120} />
      </Field>
      <div className="flex flex-col gap-3 border-t border-line pt-4">
        <h3 className="font-bold">How clients pay you</h3>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="M-Pesa Paybill number" hint="Each shop is told its own account number (its pay code).">
            <Input inputMode="numeric" value={paybill} onChange={(e) => setPaybill(e.target.value.replace(/D/g, "").slice(0, 8))} placeholder="Not used" />
          </Field>
          <Field label="M-Pesa Till number" hint="Buy Goods. They then send you the M-Pesa message.">
            <Input inputMode="numeric" value={till} onChange={(e) => setTill(e.target.value.replace(/D/g, "").slice(0, 8))} placeholder="Not used" />
          </Field>
        </div>
        <Field label="Anything else about paying" hint="Optional — a bank account, say. Shown as written.">
          <textarea
            rows={3}
            value={payNote}
            onChange={(e) => setPayNote(e.target.value)}
            maxLength={300}
            className={`w-full px-4 py-3 ${FIELD}`}
          />
        </Field>
      </div>
      {error && <Notice>{error}</Notice>}
      {msg && <Notice tone="cash">{msg}</Notice>}
      <Button type="submit" disabled={busy} className="sm:w-40">
        {busy ? <Spinner /> : "Save"}
      </Button>
    </form>
  );
}
