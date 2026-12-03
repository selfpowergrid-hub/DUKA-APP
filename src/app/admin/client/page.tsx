"use client";

import { Suspense, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  deletePerson,
  deleteShop,
  getSettings,
  getPricing,
  personDetail,
  makeTemporaryPassword,
  setPassword,
  setShopStatus,
  setSubscription,
  setUserActive,
  takePayment,
  shopDetail,
  type PersonDetail,
  type ShopDetail,
} from "@/lib/admin";
import { formatDay, money, todayInNairobi } from "@/lib/format";
import { formatKenyaPhone } from "@/lib/phone";
import {
  billingState,
  kes,
  payOption,
  paymentCovers,
  payCode,
  shortDay,
  standingName,
  TERMS,
  type PayKind,
  type Pricing,
  type Term,
} from "@/lib/billing";
import { Button, Field, Input, Notice, Select, Spinner } from "@/components/ui";
import { StatusBadge } from "@/components/admin-status-badge";

/**
 * One client (shop) in full, for the provider: who signs in, how they use it,
 * their plan and payments — and the levers: pause, resume, temporary
 * password, switch a person off. Every lever is a database function that
 * checks the caller is a platform admin and records what it did.
 */
export default function ClientPage() {
  return (
    <Suspense fallback={<div className="p-4 text-muted">Loading…</div>}>
      <Chooser />
    </Suspense>
  );
}

const when = (iso: string | null | undefined) => (iso ? formatDay(iso.slice(0, 10)) : "—");

/** A shop opens as a client; an account in no shop (0024) opens as a person. */
function Chooser() {
  const params = useSearchParams();
  const shop = params.get("shop");
  const user = params.get("user");
  if (!shop && user) return <PersonScreen userId={user} />;
  return <ClientScreen />;
}

function PersonScreen({ userId }: { userId: string }) {
  const [p, setP] = useState<PersonDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pw, setPw] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [gone, setGone] = useState<string | null>(null);

  useEffect(() => {
    const t = setTimeout(async () => {
      try {
        setP(await personDetail(userId));
      } catch (err) {
        setError(err instanceof Error ? err.message : "Could not load this account");
      }
    }, 0);
    return () => clearTimeout(t);
  }, [userId]);

  async function savePassword() {
    setBusy(true);
    setError(null);
    setMsg(null);
    try {
      await setPassword(userId, pw);
      setMsg(`Done. Tell them to sign in with: ${pw}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not set it");
    } finally {
      setBusy(false);
    }
  }

  const rows: Array<[string, string]> = p
    ? [
        ["Email", p.email ?? "—"],
        ["Phone", p.phone ? formatKenyaPhone(p.phone) : "Not given"],
        ["Email confirmed", p.email_confirmed ? "Yes" : "No — they have not opened the confirmation email"],
        ["Invited by", p.invited_by ?? "—"],
        ["Shop name given at sign-up", p.shop_name_given ?? "—"],
        ["Account made", when(p.created_at)],
        ["Last sign-in", p.last_sign_in_at ? when(p.last_sign_in_at) : "Never"],
      ]
    : [];

  if (gone) return <Deleted message={gone} />;
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 p-4 lg:p-6">
      <Link href="/admin" className="inline-flex min-h-11 items-center text-sm text-muted hover:text-ink">
        ← All clients
      </Link>
      {error && <Notice>{error}</Notice>}
      {!p && !error && (
        <div className="flex justify-center p-8 text-muted">
          <Spinner />
        </div>
      )}
      {p && (
        <>
          <header className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h1 className="text-2xl font-bold lg:text-3xl">{p.full_name || p.email}</h1>
              <p className="text-muted">An account that is not in any shop yet.</p>
            </div>
            <StatusBadge user={{ shop_status: null, user_active: false }} />
          </header>
          <Card
            title="Why no shop?"
            hint={
              p.invited_by
                ? `${p.invited_by} invited them, and they signed up — but they have not confirmed their email, so they have not joined yet.`
                : "They have an account but belong to no shop — an invitation that was cancelled, or a sign-up that did not finish."
            }
          >
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
              {rows.map(([k, v]) => (
                <div key={k} className="contents">
                  <dt className="text-muted">{k}</dt>
                  <dd className="min-w-0 break-words">{v}</dd>
                </div>
              ))}
            </dl>
          </Card>
          <Card
            title="Temporary password"
            hint="Passwords are stored scrambled, one way — nobody can see one. Set a temporary one and tell them."
          >
            <div className="flex flex-col gap-2">
              <Field label="Temporary password" hint="At least 8 characters.">
                <Input value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="off" />
              </Field>
              <div className="flex flex-wrap gap-2">
                <Button variant="neutral" onClick={() => setPw(makeTemporaryPassword())}>
                  Suggest one
                </Button>
                <Button disabled={busy || pw.length < 8} onClick={savePassword}>
                  {busy ? <Spinner /> : "Set password"}
                </Button>
              </div>
              {msg && <Notice tone="cash">{msg}</Notice>}
            </div>
          </Card>
          {p.email && (
            <DeleteCard
              title="Delete this account"
              what={
                <p>
                  Removes the login <strong className="text-ink">{p.email}</strong> for good. It is in no shop, so
                  nothing else goes with it. The email can be used to sign up again.
                  {p.invited_by ? ` ${p.invited_by}'s invitation to this email stays theirs.` : ""}
                </p>
              }
              confirmLabel={`Type the email — ${p.email} — to confirm`}
              expected={p.email}
              ignoreCase
              onDelete={async (typed) => {
                await deletePerson(p.user_id, typed);
                const msg = `The account ${p.email} has been deleted.`;
                setGone(msg);
                return msg;
              }}
            />
          )}
        </>
      )}
    </div>
  );
}

function ClientScreen() {
  const params = useSearchParams();
  const shopId = params.get("shop") ?? "";
  const focusUser = params.get("user");
  const [d, setD] = useState<ShopDetail | null>(null);
  // The price list (0027): null before that migration — payments then wait.
  const [pricing, setPricing] = useState<Pricing | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [gone, setGone] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [detail, p] = await Promise.all([shopDetail(shopId), getPricing().catch(() => null)]);
      setD(detail);
      setPricing(p);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load this client");
    }
  }, [shopId]);
  useEffect(() => {
    const t = setTimeout(load, 0);
    return () => clearTimeout(t);
  }, [load]);

  if (gone) return <Deleted message={gone} />;
  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-4 p-4 lg:p-6">
      <Link href="/admin" className="inline-flex min-h-11 items-center text-sm text-muted hover:text-ink">
        ← All clients
      </Link>
      {error && <Notice>{error}</Notice>}
      {!d && !error && (
        <div className="flex justify-center p-8 text-muted">
          <Spinner />
        </div>
      )}
      {d && (
        <>
          <header className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h1 className="text-2xl font-bold lg:text-3xl">{d.shop.name}</h1>
              <p className="text-muted">
                Client since {when(d.shop.created_at)} · {standingName(d.subscription?.plan_code)} · pay code{" "}
                <span className="tabular font-semibold text-ink select-all">{payCode(d.shop.id)}</span>
              </p>
            </div>
            <StatusBadge user={{ shop_status: d.shop.status, user_active: true }} lapsed={lapsedState(d, pricing) !== null} />
          </header>

          {lapsedState(d, pricing) && (
            <Notice>
              Paused automatically: {lapsedState(d, pricing)!.label.replace(/^Paused · /, "")}, past the{" "}
              {pricing!.grace_days}-day grace period. Recording a payment opens the shop again at once. To give
              them more time instead, move the paid-up date under How they pay.
            </Notice>
          )}

          <PauseCard d={d} onDone={load} />

          <div className="grid gap-4 lg:grid-cols-2 lg:items-start">
            <div className="flex flex-col gap-4">
              <People d={d} focusUser={focusUser} onDone={load} />
              <Usage d={d} />
            </div>
            <div className="flex flex-col gap-4">
              <PlanCard d={d} graceDays={pricing?.grace_days ?? null} onDone={load} />
              <Payments d={d} pricing={pricing} onDone={load} />
              <History d={d} />
            </div>
          </div>

          <DeleteCard
            title="Delete this client"
            what={
              <>
                <p>
                  Removes <strong className="text-ink">{d.shop.name}</strong> completely and cannot be undone:
                  its {d.people.length} {d.people.length === 1 ? "login" : "logins"}, {d.usage.products} products,{" "}
                  {d.usage.customers} customers, {d.usage.sales_all} sales, debts, stock, suppliers, expenses,
                  photos, its plan and {d.payments.length} recorded{" "}
                  {d.payments.length === 1 ? "payment" : "payments"}.
                </p>
                <p className="mt-1">
                  Your trail keeps one line: that it was deleted, by you, and how much was in it. Their emails
                  can be used to sign up again as a new shop. If they only haven&apos;t paid, pause instead.
                </p>
              </>
            }
            confirmLabel={`Type the shop's name — ${d.shop.name} — to confirm`}
            expected={d.shop.name}
            onDelete={async (typed) => {
              const r = await deleteShop(d.shop.id, typed);
              const msg = `${r.shop_name} and everything in it has been deleted (${r.people} ${r.people === 1 ? "login" : "logins"}, ${r.sales} sales).`;
              setGone(msg);
              return msg;
            }}
          />
        </>
      )}
    </div>
  );
}

/**
 * Delete for good (0026). Hidden behind a first click, then the exact name or
 * email must be typed — the database checks that too, so a slip here cannot
 * delete the wrong thing. On success the page says so and offers the way back.
 */
function DeleteCard({
  title,
  what,
  confirmLabel,
  expected,
  ignoreCase,
  onDelete,
}: {
  title: string;
  what: React.ReactNode;
  confirmLabel: string;
  expected: string;
  ignoreCase?: boolean;
  /** Deletes, and returns the sentence the page then shows instead of itself. */
  onDelete: (typed: string) => Promise<string>;
}) {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const norm = (s: string) => (ignoreCase ? s.trim().toLowerCase() : s.trim());
  const matches = norm(typed) === norm(expected) && typed.trim() !== "";

  async function go() {
    setBusy(true);
    setError(null);
    try {
      await onDelete(typed);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not delete it");
      setBusy(false);
    }
  }

  return (
    <section className="rounded-2xl border-2 border-danger/30 bg-surface p-4 shadow-sm sm:p-5">
      <h2 className="text-lg font-bold text-danger">{title}</h2>
      <div className="mt-1 text-sm text-muted">{what}</div>
      {!open ? (
        <Button variant="neutral" className="mt-3 text-danger sm:w-56" onClick={() => setOpen(true)}>
          {title}…
        </Button>
      ) : (
        <div className="mt-3 flex flex-col gap-3">
          <Field label={confirmLabel}>
            <Input
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              placeholder={expected}
              autoComplete="off"
              autoFocus
            />
          </Field>
          <div className="flex flex-col gap-2 sm:flex-row">
            <Button variant="danger" disabled={busy || !matches} onClick={go} className="sm:w-56">
              {busy ? <Spinner /> : "Delete for good"}
            </Button>
            <Button
              variant="ghost"
              onClick={() => {
                setOpen(false);
                setTyped("");
                setError(null);
              }}
              className="sm:w-32"
            >
              Cancel
            </Button>
          </div>
        </div>
      )}
      {error && (
        <div className="mt-3">
          <Notice>{error}</Notice>
        </div>
      )}
    </section>
  );
}

/** What a client or person page becomes once it has been deleted. */
function Deleted({ message }: { message: string }) {
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 p-4 lg:p-6">
      <section className="rounded-2xl border border-line bg-surface p-5 shadow-sm sm:p-6" role="status">
        <h1 className="text-2xl font-bold">Deleted</h1>
        <p className="mt-2 text-base text-ink">{message}</p>
        <Link href="/admin" className="mt-4 inline-flex min-h-12 items-center font-semibold underline">
          ← Back to all clients
        </Link>
      </section>
    </div>
  );
}

function Card({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section className="rounded-2xl border border-line bg-surface p-4 shadow-sm sm:p-5">
      <h2 className="text-lg font-bold">{title}</h2>
      {hint && <p className="text-sm text-muted">{hint}</p>}
      <div className="mt-3">{children}</div>
    </section>
  );
}

function PauseCard({ d, onDone }: { d: ShopDetail; onDone: () => void }) {
  const [reason, setReason] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const paused = d.shop.status === "paused";
  // A paused shop is shown the provider's contacts. With none saved it is shown
  // nothing to call — say so here, where the pausing happens.
  const [noContacts, setNoContacts] = useState(false);
  useEffect(() => {
    getSettings()
      .then((s) => setNoContacts(!s.support_phone && !s.support_email))
      .catch(() => {});
  }, []);

  async function go(status: "active" | "paused") {
    setBusy(true);
    setError(null);
    try {
      await setShopStatus(d.shop.id, status, status === "paused" ? reason : null);
      setConfirm(false);
      setReason("");
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not change it");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      className={`rounded-2xl border-2 p-4 shadow-sm sm:p-5 ${paused ? "border-danger/40 bg-danger-soft" : "border-line bg-surface"}`}
    >
      {paused ? (
        <>
          <h2 className="text-lg font-bold text-danger">This shop is paused</h2>
          <p className="mt-1 text-ink">
            Since {when(d.shop.paused_at)} · Reason: {d.shop.paused_reason ?? "—"}
          </p>
          <p className="mt-1 text-sm text-muted">
            Everyone in it is refused by the server. Their phones keep every unsent sale, and send it the
            moment you resume.
          </p>
          <Button className="mt-3 sm:w-48" disabled={busy} onClick={() => go("active")}>
            {busy ? <Spinner /> : "Resume the shop"}
          </Button>
        </>
      ) : (
        <>
          <h2 className="text-lg font-bold">Pause this shop</h2>
          <p className="text-sm text-muted">
            For non-payment. Everyone in the shop is stopped from selling and recording until you resume
            it. Nothing is deleted. When they sign in they are shown the reason below and your contact details.
          </p>
          {!confirm ? (
            <Button variant="neutral" className="mt-3 sm:w-48" onClick={() => setConfirm(true)}>
              Pause…
            </Button>
          ) : (
            <div className="mt-3 flex flex-col gap-3">
              <Field label="Reason — the shop sees this, word it for them">
                <Input
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="December subscription not paid"
                  maxLength={200}
                  autoFocus
                />
              </Field>
              <div className="flex flex-col gap-2 sm:flex-row">
                <Button variant="danger" disabled={busy || !reason.trim()} onClick={() => go("paused")} className="sm:w-48">
                  {busy ? <Spinner /> : "Pause the shop"}
                </Button>
                <Button variant="ghost" onClick={() => setConfirm(false)} className="sm:w-32">
                  Cancel
                </Button>
              </div>
            </div>
          )}
        </>
      )}
      {noContacts && (
        <div className="mt-3">
          <Notice tone="warn">
            Paused shops can&apos;t see how to reach you: your phone and email aren&apos;t set.{" "}
            <Link href="/admin?tab=settings" className="underline">
              Add them in Settings
            </Link>
            .
          </Notice>
        </div>
      )}
      {error && (
        <div className="mt-3">
          <Notice>{error}</Notice>
        </div>
      )}
    </section>
  );
}

function People({ d, focusUser, onDone }: { d: ShopDetail; focusUser: string | null; onDone: () => void }) {
  return (
    <Card
      title={`People (${d.people.length})`}
      hint="Passwords are stored scrambled, one way — nobody can see one, you included. You can set a temporary password and tell the person."
    >
      <ul className="flex flex-col gap-3">
        {d.people.map((p) => (
          <Person key={p.user_id} p={p} focused={p.user_id === focusUser} onDone={onDone} />
        ))}
      </ul>
    </Card>
  );
}

function Person({
  p,
  focused,
  onDone,
}: {
  p: ShopDetail["people"][number];
  focused: boolean;
  onDone: () => void;
}) {
  const [pwOpen, setPwOpen] = useState(false);
  const [pw, setPw] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function savePassword() {
    setBusy(true);
    setError(null);
    setMsg(null);
    try {
      await setPassword(p.user_id, pw);
      setMsg(`Done. Tell ${p.full_name || "them"} to sign in with: ${pw}`);
      setPwOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not set it");
    } finally {
      setBusy(false);
    }
  }

  async function toggleActive() {
    setBusy(true);
    setError(null);
    try {
      await setUserActive(p.user_id, !p.is_active);
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not change it");
    } finally {
      setBusy(false);
    }
  }

  const rows: Array<[string, string]> = [
    ["Email", p.email ?? "—"],
    ["Phone", p.phone ? formatKenyaPhone(p.phone) : "Not given"],
    ["Email confirmed", p.email_confirmed ? "Yes" : "No"],
    ["Joined", when(p.joined_at)],
    ["Last sign-in", p.last_sign_in_at ? when(p.last_sign_in_at) : "Never"],
  ];

  return (
    <li className={`rounded-xl border p-3 ${focused ? "border-brand bg-brand-soft/40" : "border-line"}`}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="font-semibold">{p.full_name || p.email}</p>
          <p className="text-sm text-muted">{p.role === "owner" ? "Owner" : "Cashier"}</p>
        </div>
        <span
          className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-bold ${
            p.is_active ? "bg-panel text-ink" : "bg-warn-soft text-warn"
          }`}
        >
          {p.is_active ? "Can sign in" : "Switched off"}
        </span>
      </div>
      <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-muted">{k}</dt>
            <dd className="min-w-0 break-words">{v}</dd>
          </div>
        ))}
      </dl>

      {pwOpen ? (
        <div className="mt-3 flex flex-col gap-2">
          <Field label="Temporary password" hint="At least 8 characters. Read it to them; they can keep it or ask you to change it.">
            <Input value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="off" />
          </Field>
          <div className="flex flex-wrap gap-2">
            <Button variant="neutral" onClick={() => setPw(makeTemporaryPassword())}>
              Suggest one
            </Button>
            <Button disabled={busy || pw.length < 8} onClick={savePassword}>
              {busy ? <Spinner /> : "Set password"}
            </Button>
            <Button variant="ghost" onClick={() => setPwOpen(false)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <div className="mt-3 flex flex-wrap gap-2">
          <Button
            variant="neutral"
            onClick={() => {
              setPw(makeTemporaryPassword());
              setPwOpen(true);
              setMsg(null);
            }}
          >
            Set a temporary password
          </Button>
          <Button variant={p.is_active ? "ghost" : "neutral"} disabled={busy} onClick={toggleActive}>
            {p.is_active ? "Switch off sign-in" : "Switch sign-in back on"}
          </Button>
        </div>
      )}
      {msg && (
        <div className="mt-2">
          <Notice tone="cash">{msg}</Notice>
        </div>
      )}
      {error && (
        <div className="mt-2">
          <Notice>{error}</Notice>
        </div>
      )}
    </li>
  );
}

function Usage({ d }: { d: ShopDetail }) {
  const u = d.usage;
  const tiles: Array<[string, string]> = [
    ["Products", String(u.products)],
    ["Customers", String(u.customers)],
    ["Sales, last 30 days", String(u.sales_30d)],
    ["Takings, last 30 days", money(Number(u.takings_30d))],
    ["Sales, all time", String(u.sales_all)],
    ["Last sale", u.last_sale_at ? when(u.last_sale_at) : "None yet"],
  ];
  return (
    <Card title="How they use it" hint="Counts only — what they sold stays theirs.">
      <div className="grid grid-cols-2 gap-2">
        {tiles.map(([k, v]) => (
          <div key={k} className="rounded-xl bg-panel p-3">
            <p className="text-xs text-muted">{k}</p>
            <p className="tabular text-lg font-bold">{v}</p>
          </div>
        ))}
      </div>
    </Card>
  );
}

const SUB_STATUSES = [
  ["active", "Active"],
  ["trialing", "On trial"],
  ["past_due", "Payment overdue"],
  ["cancelled", "Cancelled"],
] as const;

/** The three ways a shop can stand (0027). */
const STANDINGS: Array<[string, string]> = [
  ["free", "Free (complimentary) — never billed"],
  ["subscription", "Subscription — pays for 1, 3, 6 or 12 months"],
  ["outright", "Outright — bought it, pays yearly maintenance"],
];

/** One line: "Subscription — Payment due in 3 days". */
/** Paused by the database for not paying (0028)? The state if so, else null. */
function lapsedState(d: ShopDetail, pricing: Pricing | null) {
  if (!pricing || d.shop.status === "paused") return null;
  const s = d.subscription;
  const state = billingState({
    planCode: s?.plan_code,
    status: s?.status,
    periodEnd: s?.current_period_end,
    today: todayInNairobi(),
    graceDays: pricing.grace_days,
  });
  return state.kind === "lapsed" ? state : null;
}

function PlanStanding({ d, graceDays }: { d: ShopDetail; graceDays: number | null }) {
  const s = d.subscription;
  const state = billingState({
    planCode: s?.plan_code,
    status: s?.status,
    periodEnd: s?.current_period_end,
    today: todayInNairobi(),
    graceDays,
  });
  const tone =
    state.kind === "overdue" || state.kind === "lapsed"
      ? "bg-danger-soft text-danger"
      : state.kind === "due"
        ? "bg-warn-soft text-warn"
        : state.kind === "paid"
          ? "bg-cash-soft text-cash-dark"
          : "bg-panel text-ink";
  return (
    <div className={`rounded-xl px-4 py-3 ${tone}`} role="status">
      <p className="font-semibold">
        {standingName(s?.plan_code)}
        {s?.plan_code === "free" ? " (complimentary)" : ""}
      </p>
      <p className="text-sm">{state.kind === "free" ? "Never billed, never paused for payment." : state.label}</p>
    </div>
  );
}

function PlanCard({ d, graceDays, onDone }: { d: ShopDetail; graceDays: number | null; onDone: () => void }) {
  const s = d.subscription;
  const [plan, setPlan] = useState(s?.plan_code ?? "free");
  const [status, setStatus] = useState(s?.status ?? "active");
  const [until, setUntil] = useState(s?.current_period_end ?? "");
  const [notes, setNotes] = useState(s?.notes ?? "");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const isFree = plan === "free";
  const options = STANDINGS.some(([v]) => v === plan) ? STANDINGS : [...STANDINGS, [plan, plan] as [string, string]];

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setMsg(null);
    try {
      await setSubscription(d.shop.id, plan, isFree ? "active" : status, isFree ? null : until || null, notes || null);
      setMsg(isFree ? "Saved. This shop is free: never billed." : "Saved.");
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card
      title="How they pay"
      hint="Make a shop free, or correct its dates by hand. Recording a payment below moves the date on by itself."
    >
      <form onSubmit={save} className="flex flex-col gap-3">
        <PlanStanding d={d} graceDays={graceDays} />
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="This shop is">
            <Select value={plan} onChange={(e) => setPlan(e.target.value)}>
              {options.map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </Select>
          </Field>
          {!isFree && (
            <Field label="Status">
              <Select value={status} onChange={(e) => setStatus(e.target.value)}>
                {SUB_STATUSES.map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          {!isFree && (
            <Field label="Paid up until" hint="The last day paid for (or the last day of the trial).">
              <Input type="date" value={until} onChange={(e) => setUntil(e.target.value)} />
            </Field>
          )}
          <Field label="Notes">
            <Input value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={300} />
          </Field>
        </div>
        {error && <Notice>{error}</Notice>}
        {msg && <Notice tone="cash">{msg}</Notice>}
        <Button type="submit" disabled={busy} className="sm:w-40">
          {busy ? <Spinner /> : "Save"}
        </Button>
      </form>
    </Card>
  );
}

type PayChoice = { key: string; kind: PayKind; months: Term | null; label: string; amount: number | null };

/** What this shop can pay for, at list price: months, or outright → maintenance. */
function payChoices(pricing: Pricing, planCode: string | null | undefined): PayChoice[] {
  if (planCode === "outright") {
    const m = payOption(pricing, "maintenance");
    return [{ key: "maintenance", kind: "maintenance", months: null, ...m }];
  }
  const months: PayChoice[] = TERMS.map((t) => ({ key: String(t), kind: "months" as const, months: t, ...payOption(pricing, "months", t) }));
  if (pricing.price_outright) months.push({ key: "outright", kind: "outright", months: null, ...payOption(pricing, "outright") });
  return months;
}

/** How a payment reads in the list: "6 months (1 free)", "Outright", "Maintenance". */
function paymentWhat(p: ShopDetail["payments"][number]): string | null {
  if (p.kind === "months" && p.months) return `${p.months} ${p.months === 1 ? "month" : "months"}${p.free_months ? ` (${p.free_months} free)` : ""}`;
  if (p.kind === "outright") return "Outright";
  if (p.kind === "maintenance") return "Maintenance";
  return null;
}

function Payments({ d, pricing, onDone }: { d: ShopDetail; pricing: Pricing | null; onDone: () => void }) {
  const planCode = d.subscription?.plan_code;
  const choices = pricing ? payChoices(pricing, planCode) : [];
  const [open, setOpen] = useState(false);
  const [key, setKey] = useState(choices[0]?.key ?? "1");
  const [amount, setAmount] = useState("");
  const [amountTouched, setAmountTouched] = useState(false);
  const [method, setMethod] = useState<"mpesa" | "cash" | "bank" | "other">("mpesa");
  const [reference, setReference] = useState("");
  const [paidOn, setPaidOn] = useState(todayInNairobi());
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const choice = choices.find((c) => c.key === key) ?? choices[0];
  // The list price, until the admin types another amount.
  const amountValue = amountTouched ? amount : choice?.amount != null ? String(Number(choice.amount)) : "";
  const covers = choice
    ? paymentCovers({ kind: choice.kind, months: choice.months ?? undefined, paidOn, currentEnd: d.subscription?.current_period_end })
    : null;

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!choice) return;
    setBusy(true);
    setError(null);
    setMsg(null);
    try {
      const n = Number(amountValue.replace(/,/g, ""));
      if (!(n > 0)) throw new Error("Enter the amount paid.");
      const r = await takePayment({
        shopId: d.shop.id,
        kind: choice.kind,
        months: choice.months,
        amount: n,
        method,
        reference: reference || null,
        paidOn,
        note: note || null,
      });
      setOpen(false);
      setAmount("");
      setAmountTouched(false);
      setReference("");
      setNote("");
      setMsg(`Recorded. Paid up until ${shortDay(r.covers_until)}.`);
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not record it");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card title="Payments" hint="Recorded by hand for now. M-Pesa can fill this in later.">
      {d.payments.length === 0 ? (
        <p className="text-sm text-muted">None recorded yet.</p>
      ) : (
        <ul className="flex flex-col divide-y divide-line">
          {d.payments.map((p) => (
            <li key={p.id} className="flex items-baseline justify-between gap-2 py-2 text-sm">
              <span className="min-w-0">
                <span className="font-semibold">{when(p.paid_on)}</span>
                <span className="text-muted">
                  {paymentWhat(p) ? ` · ${paymentWhat(p)}` : ""}
                  {" "}
                  · {p.method === "mpesa" ? "M-Pesa" : p.method}
                  {p.reference ? ` ${p.reference}` : ""}
                  {p.covers_until ? ` · to ${when(p.covers_until)}` : ""}
                </span>
              </span>
              <span className="tabular shrink-0 font-semibold">{money(Number(p.amount))}</span>
            </li>
          ))}
        </ul>
      )}
      {msg && (
        <div className="mt-3">
          <Notice tone="cash">{msg}</Notice>
        </div>
      )}
      {!pricing ? (
        <p className="mt-3 text-sm text-muted">
          Set your price list first (Settings → Price list) — run supabase/migrations/0027_plans_billing.sql if it
          is not there.
        </p>
      ) : !open ? (
        <Button variant="neutral" className="mt-3 sm:w-48" onClick={() => setOpen(true)}>
          + Record a payment
        </Button>
      ) : (
        <form onSubmit={save} className="mt-3 flex flex-col gap-3">
          {planCode === "free" && (
            <Notice tone="warn">This shop is free. Recording a payment moves it onto what it pays for.</Notice>
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Paid for">
              <Select
                value={choice?.key ?? ""}
                onChange={(e) => {
                  setKey(e.target.value);
                  setAmountTouched(false);
                }}
              >
                {choices.map((c) => (
                  <option key={c.key} value={c.key}>
                    {c.label}
                    {c.amount != null ? ` — ${kes(Number(c.amount))}` : " — no price set"}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Amount paid (KES)" hint={amountTouched ? "Not the list price — that is fine." : "The list price. Change it if they paid another amount."}>
              <Input
                inputMode="decimal"
                value={amountValue}
                onChange={(e) => {
                  setAmountTouched(true);
                  setAmount(e.target.value.replace(/[^\d.,]/g, ""));
                }}
                required
              />
            </Field>
            <Field label="How">
              <Select value={method} onChange={(e) => setMethod(e.target.value as typeof method)}>
                <option value="mpesa">M-Pesa</option>
                <option value="cash">Cash</option>
                <option value="bank">Bank</option>
                <option value="other">Other</option>
              </Select>
            </Field>
            <Field label="Reference" hint="The M-Pesa code, or the bank reference.">
              <Input value={reference} onChange={(e) => setReference(e.target.value)} maxLength={60} />
            </Field>
            <Field label="Paid on">
              <Input type="date" value={paidOn} onChange={(e) => setPaidOn(e.target.value)} required />
            </Field>
            <Field label="Note">
              <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} />
            </Field>
          </div>
          {covers && (
            <p className="rounded-xl bg-cash-soft px-4 py-3 text-sm text-cash-dark" role="status">
              Paid up until <strong>{shortDay(covers)}</strong>
              {choice?.kind === "outright" ? " — the first year is included." : "."}
            </p>
          )}
          {error && <Notice>{error}</Notice>}
          <div className="flex gap-2">
            <Button type="submit" disabled={busy} className="sm:w-44">
              {busy ? <Spinner /> : "Record payment"}
            </Button>
            <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
          </div>
        </form>
      )}
    </Card>
  );
}

const ACTION_WORDS: Record<string, string> = {
  shop_paused: "Paused the shop",
  shop_resumed: "Resumed the shop",
  subscription_changed: "Changed the plan",
  payment_recorded: "Recorded a payment",

  password_set: "Set a temporary password",
  user_disabled: "Switched off a person's sign-in",
  user_enabled: "Switched a person's sign-in back on",
};

function History({ d }: { d: ShopDetail }) {
  return (
    <Card title="Admin history" hint="Every action taken on this client. Nobody can change it.">
      {d.history.length === 0 ? (
        <p className="text-sm text-muted">Nothing yet.</p>
      ) : (
        <ul className="flex flex-col divide-y divide-line text-sm">
          {d.history.map((h, i) => (
            <li key={i} className="py-2">
              <span className="font-semibold">{ACTION_WORDS[h.action] ?? h.action}</span>
              <span className="text-muted">
                {" "}
                · {when(h.at)}
                {h.actor ? ` · by ${h.actor}` : ""}
                {typeof h.detail?.reason === "string" ? ` · “${h.detail.reason}”` : ""}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
