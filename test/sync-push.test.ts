/**
 * Push path — when the device has a connection, does a save reach the server,
 * and does it survive the server forgetting who the device is?
 *
 * Timing (each of these used to make a save wait when it did not need to):
 *   1. a save made while a sync cycle was running waited for the 30-second poll;
 *   2. after a dropped connection, entries sat out a five-minute backoff even
 *      once the connection was back;
 *   3. one entry succeeding — proof the network is up — did nothing for the
 *      entries still backing off behind it.
 *
 * The sign-in (what actually happened in a shop): Supabase's token lapsed while
 * the app kept trading from its cached session. Every send went out anonymous,
 * the server answered "no shop for current user", and five honest records were
 * marked stuck — with "Stop trying to send this" as the only button on offer.
 * These checks prove the repair of that state, that it cannot recur, and that
 * signing in again never costs local data.
 *
 * Runs the real sync loop and the real Supabase client against a fake server
 * that speaks just enough of Supabase Auth and PostgREST.
 *
 * Run: npm run test:push
 */
import "fake-indexeddb/auto";

process.env.NEXT_PUBLIC_SUPABASE_URL = "http://fake-supabase.test";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "fake-anon-key";

// A browser cookie jar, so the Supabase browser client can keep a session in
// Node exactly as it does in the shop's browser.
const jar = new Map<string, string>();
const fakeDocument = {
  get cookie() {
    return [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
  },
  set cookie(str: string) {
    const [pair, ...attrs] = str.split(";");
    const i = pair.indexOf("=");
    const key = pair.slice(0, i).trim();
    const value = pair.slice(i + 1).trim();
    const expired = attrs.some((a) => /max-age=0\b|expires=thu, 01 jan 1970/i.test(a.trim()));
    if (expired || value === "") jar.delete(key);
    else jar.set(key, value);
  },
};
Object.assign(globalThis, { document: fakeDocument, window: globalThis });

import { db, META_KEYS, metaGet, metaSet } from "../src/lib/db";
import {
  flush,
  getStatus,
  kick,
  MAX_ATTEMPTS,
  outboxEntry,
  retryNow,
} from "../src/lib/sync";
import { reauthenticate, signOut } from "../src/lib/auth";
import { supabase } from "../src/lib/supabase";
import type { Session } from "../src/lib/types";

let failures = 0;
function expect(name: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  console.log(`${ok ? "PASS " : "FAIL "} ${name}${detail ? "  — " + detail : ""}`);
}

const SESSION: Session = {
  user_id: "00000000-0000-4000-8000-000000000001",
  shop_id: "00000000-0000-4000-8000-0000000000aa",
  shop_name: "Duka ya Wilson",
  role: "owner",
  full_name: "Wilson Koech",
  email: "owner@duka.ke",
};
const PASSWORD = "correct horse";
const PRODUCT = "00000000-0000-4000-8000-00000000c0de";

// ---------------------------------------------------------------------------
// The fake server
// ---------------------------------------------------------------------------

/** Uploads the server accepted: the id of each entity sent. */
const sentIds: string[] = [];
let offline = false;
let latencyMs = 0;
/** Reads (GETs to the REST API) — to prove nothing is pulled while signed out. */
let restReads = 0;
/** Issued access tokens the server still honours. */
const liveTokens = new Set<string>();
/** When true the server has revoked every token (but will refresh). */
let revokeAllTokens = false;
let refreshAllowed = true;
/** The provider has paused this shop (0023). */
let shopPaused = false;
const PAUSED_MESSAGE = "This shop's account is paused. Contact the provider of Duka Lite to restore it.";

const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
let tokenN = 0;
function issueSession() {
  tokenN++;
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const access = `${b64({ alg: "HS256", typ: "JWT" })}.${b64({
    sub: SESSION.user_id,
    exp,
    role: "authenticated",
    n: tokenN,
  })}.sig`;
  liveTokens.add(access);
  return {
    access_token: access,
    token_type: "bearer",
    expires_in: 3600,
    expires_at: exp,
    refresh_token: `refresh-${tokenN}`,
    user: { id: SESSION.user_id, aud: "authenticated", role: "authenticated", email: SESSION.email },
  };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

async function fakeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  const method = (init?.method ?? "GET").toUpperCase();
  const headers = new Headers(init?.headers);
  const bearer = (headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  const signedIn = liveTokens.has(bearer) && !revokeAllTokens;

  if (offline) throw new TypeError("Failed to fetch");
  if (latencyMs) await new Promise((r) => setTimeout(r, latencyMs));

  // --- Supabase Auth --------------------------------------------------------
  if (url.pathname === "/auth/v1/health") {
    return new Response(null, { status: 200, headers: { date: new Date().toUTCString() } });
  }
  if (url.pathname === "/auth/v1/token") {
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    if (url.searchParams.get("grant_type") === "password") {
      return body.password === PASSWORD && body.email === SESSION.email
        ? json(issueSession())
        : json({ code: 400, error_code: "invalid_credentials", msg: "Invalid login credentials" }, 400);
    }
    if (url.searchParams.get("grant_type") === "refresh_token") {
      if (!refreshAllowed) {
        return json({ code: 400, error_code: "refresh_token_not_found", msg: "Invalid Refresh Token: Refresh Token Not Found" }, 400);
      }
      revokeAllTokens = false;
      return json(issueSession());
    }
  }
  if (url.pathname === "/auth/v1/user") {
    return signedIn
      ? json({ id: SESSION.user_id, aud: "authenticated", role: "authenticated", email: SESSION.email })
      : json({ code: 401, msg: "invalid JWT" }, 401);
  }
  if (url.pathname === "/auth/v1/logout") return new Response(null, { status: 204 });

  // --- PostgREST ------------------------------------------------------------
  if (url.pathname.startsWith("/rest/v1/rpc/") && method === "POST") {
    if (revokeAllTokens && liveTokens.has(bearer)) {
      return json({ code: "PGRST301", message: "JWT expired" }, 401);
    }
    // What the live server says to a caller with no identity: auth.uid() is
    // null, so current_shop_id() is null, so every sync function refuses.
    if (!signedIn) return json({ code: "P0001", message: "no shop for current user" }, 400);
    const fn = url.pathname.slice("/rest/v1/rpc/".length);
    if (fn === "my_account_status") {
      return json(
        shopPaused
          ? { shop_status: "paused", paused_reason: "November not paid", is_admin: false, support_phone: "+254700123456" }
          : { shop_status: "active", paused_reason: null, is_admin: false },
      );
    }
    // A paused shop: the server refuses every request, loudly (0023).
    if (shopPaused) return json({ code: "P0001", message: PAUSED_MESSAGE, hint: "shop_paused" }, 400);
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    const first = Object.values(body)[0] as { id?: string } | undefined;
    sentIds.push(String(first?.id ?? ""));
    return new Response("null", { status: 200, headers: { "content-type": "application/json" } });
  }
  if (method === "GET") restReads++;
  if (shopPaused && url.pathname.startsWith("/rest/v1/")) {
    return json({ code: "P0001", message: PAUSED_MESSAGE, hint: "shop_paused" }, 400);
  }
  if (url.pathname === "/rest/v1/users" && signedIn) {
    const row = {
      id: SESSION.user_id,
      shop_id: SESSION.shop_id,
      role: SESSION.role,
      full_name: SESSION.full_name,
      shops: { name: SESSION.shop_name },
    };
    const wantsObject = (headers.get("accept") ?? "").includes("vnd.pgrst.object");
    return json(wantsObject ? row : [row]);
  }
  // Everything else: an empty table.
  return new Response("[]", {
    status: 200,
    headers: { "content-type": "application/json", "content-range": "*/0" },
  });
}

// ---------------------------------------------------------------------------

const sent = (id: string) => sentIds.includes(id);

async function waitFor(ok: () => boolean | Promise<boolean>, ms: number): Promise<boolean> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (await ok()) return true;
    await new Promise((r) => setTimeout(r, 20));
  }
  return ok();
}

/** Wait for the loop to go quiet: nothing due left to send. */
async function settle() {
  await waitFor(async () => (await db.outbox.filter((e) => e.next_attempt_at <= Date.now()).count()) === 0, 5000);
  await new Promise((r) => setTimeout(r, 100));
}

let n = 0;
function movement() {
  n++;
  return {
    id: `5eed0000-0000-4000-8000-${String(n).padStart(12, "0")}`,
    product_id: PRODUCT,
    delta: 1,
    reason: "restock",
    created_at: new Date().toISOString(),
  };
}
async function queueSave(): Promise<string> {
  const m = movement();
  await db.outbox.add(outboxEntry("movement", m.id, m));
  return m.id;
}

async function backOff(id: string, attempts = 3) {
  const e = await db.outbox.where("entity_id").equals(id).first();
  await db.outbox.update(e!.seq!, { attempts, next_attempt_at: Date.now() + 5 * 60_000 });
}

async function main() {
  globalThis.fetch = fakeFetch as typeof fetch;
  // Node has a navigator but no onLine; the loop would treat that as offline.
  Object.defineProperty(globalThis.navigator, "onLine", { value: true, configurable: true });
  await metaSet(META_KEYS.session, SESSION);

  // =========================================================================
  // What happened before: items parked because the sign-in had lapsed.
  // =========================================================================
  // Exactly the state in the shop: five entries marked stuck with the server's
  // "no shop for current user" (and one row-level-security refusal, which for
  // an owner can only mean the same thing), plus one the owner had already
  // pressed "Stop trying to send this" on.
  const parkedIds: string[] = [];
  for (let i = 0; i < 4; i++) {
    const m = movement();
    parkedIds.push(m.id);
    await db.outbox.add({
      ...outboxEntry("movement", m.id, m),
      attempts: MAX_ATTEMPTS,
      next_attempt_at: Date.now() + 5 * 60_000,
      last_error: "rejected: no shop for current user",
    });
  }
  const rlsMove = movement();
  parkedIds.push(rlsMove.id);
  await db.outbox.add({
    ...outboxEntry("movement", rlsMove.id, rlsMove),
    attempts: MAX_ATTEMPTS,
    next_attempt_at: Date.now() + 5 * 60_000,
    last_error: 'rejected: new row violates row-level security policy for table "products"',
  });
  const archivedMove = movement();
  await db.discarded.put({
    id: `${archivedMove.id}:99`,
    kind: "movement",
    entity_id: archivedMove.id,
    payload: archivedMove,
    last_error: "rejected: no shop for current user",
    summary: "A sale of KES 360 (cash)",
    discarded_at: Date.now(),
    created_at: Date.now() - 60_000,
  });

  // Still signed out at the server: nothing may be sent or pulled, and nothing
  // may be counted against the entries.
  const readsBefore = restReads;
  await flush();
  expect("with no server sign-in, nothing is sent", parkedIds.every((id) => !sent(id)));
  expect("…nothing is pulled either (an anonymous pull reads empty tables)", restReads === readsBefore, `${restReads - readsBefore} reads`);
  expect("…and the app says a sign-in is needed", getStatus().authExpired === true);

  let signOutRefusal = "";
  try {
    await signOut();
  } catch (e) {
    signOutRefusal = e instanceof Error ? e.message : String(e);
  }
  expect(
    "signing out is still refused, and points to signing in again — not to discarding",
    /sign in again/i.test(signOutRefusal) && !/resolve them in settings/i.test(signOutRefusal),
    signOutRefusal,
  );

  let wrong = "";
  try {
    await reauthenticate("wrong password");
  } catch (e) {
    wrong = e instanceof Error ? e.message : String(e);
  }
  expect("a wrong password is refused…", /wrong email or password/i.test(wrong), wrong);
  expect(
    "…and costs nothing: every entry is still on the device",
    (await db.outbox.count()) === 5 && (await db.discarded.count()) === 1,
  );

  await reauthenticate(PASSWORD);
  await settle();
  expect(
    "signing in again sends all five stuck entries",
    await waitFor(() => parkedIds.every((id) => sent(id)), 5000),
    `${parkedIds.filter((id) => sent(id)).length} of 5`,
  );
  expect("…and the one already archived as 'stop trying'", await waitFor(() => sent(archivedMove.id), 5000));
  expect("…leaving nothing stuck and nothing in the archive", (await db.outbox.count()) === 0 && (await db.discarded.count()) === 0);
  expect("…and the warning goes away", getStatus().authExpired === false);

  // =========================================================================
  // It cannot happen again: the sign-in lapses mid-shift.
  // =========================================================================
  await supabase().auth.signOut({ scope: "local" }); // the token is simply gone
  const whileLapsed = await queueSave();
  await flush();
  const held = await db.outbox.where("entity_id").equals(whileLapsed).first();
  expect("a save made after the sign-in lapses is held, not sent anonymously", !sent(whileLapsed));
  expect("…and is never counted as a failure", !!held && held.attempts === 0 && !held.last_error);
  expect("…and the app asks for the password", getStatus().authExpired === true);
  await reauthenticate(PASSWORD);
  expect("signing in sends it at once", await waitFor(() => sent(whileLapsed), 5000));
  await settle();

  // The server revokes the token between the check and the send: refresh, retry.
  revokeAllTokens = true;
  const revoked = await queueSave();
  await flush();
  expect("a token the server stops honouring is refreshed and the save goes through", await waitFor(() => sent(revoked), 5000));
  expect("…without counting it as a failure", getStatus().authExpired === false);
  await settle();

  // And when the server refuses even the refresh, it waits for the password.
  refreshAllowed = false;
  revokeAllTokens = true;
  await new Promise((r) => setTimeout(r, 10));
  const refused = await queueSave();
  // Allow a fresh refresh attempt despite the one-a-minute guard.
  await (await import("../src/lib/sync")).flush();
  const refusedEntry = await db.outbox.where("entity_id").equals(refused).first();
  expect(
    "a refresh the server refuses leaves the save untouched, waiting for a sign-in",
    !sent(refused) && !!refusedEntry && refusedEntry.attempts === 0 && getStatus().authExpired,
  );
  refreshAllowed = true;
  revokeAllTokens = false;
  await reauthenticate(PASSWORD);
  expect("…and signing in sends it", await waitFor(() => sent(refused), 5000));
  await settle();

  // =========================================================================
  // Timing
  // =========================================================================
  // 1. a save during a running sync
  latencyMs = 150;
  const first = await queueSave();
  const cycle = flush();
  await new Promise((r) => setTimeout(r, 60));
  const t0 = Date.now();
  const during = await queueSave();
  kick(); // exactly what every save does
  await cycle;
  const landed = await waitFor(() => sent(during), 10_000);
  const took = Date.now() - t0;
  expect("a save made during a running sync is still sent", sent(first) && landed);
  expect("…as soon as that sync ends, not at the next 30-second poll", took < 10_000, `${took} ms`);
  latencyMs = 0;
  await settle();

  // 2. back online after a dropped connection
  offline = true;
  const dropped = await queueSave();
  await flush();
  const e = await db.outbox.where("entity_id").equals(dropped).first();
  expect(
    "a dropped connection does not mark the save as anything — it is simply retried",
    !!e && !sent(dropped) && (e.attempts <= 1),
  );
  await backOff(dropped);
  offline = false;
  await flush();
  expect("left alone, a backed-off save waits out its backoff", !sent(dropped));
  await retryNow(); // what the 'online' event and returning to the app now do
  await flush();
  expect("coming back online sends it immediately", sent(dropped));
  await settle();

  // 3. one success pulls the rest through
  const stuck = await queueSave();
  await backOff(stuck);
  const fresh = await queueSave();
  await flush();
  expect("a new save goes straight out", sent(fresh));
  expect(
    "and, proving the network is up, takes the backed-off save with it",
    await waitFor(() => sent(stuck), 5000),
  );
  await settle();

  // Parked entries refused on their merits keep their slow retry.
  const parked = await queueSave();
  await backOff(parked, MAX_ATTEMPTS);
  await retryNow();
  const p = await db.outbox.where("entity_id").equals(parked).first();
  expect(
    "a parked save (a fault the network cannot fix) is not rushed by coming online",
    !!p && p.next_attempt_at > Date.now() + 60_000,
  );

  // =======================================================================
  // A shop the provider has paused (0023)
  // =======================================================================
  await settle();
  shopPaused = true;
  const whilePaused = await queueSave();
  kick();
  await waitFor(() => getStatus().account?.shop_status === "paused", 5000);
  await new Promise((r) => setTimeout(r, 300));
  const pausedEntry = await db.outbox.where("entity_id").equals(whilePaused).first();
  expect("a save made while the shop is paused is not sent", !sent(whilePaused));
  expect(
    "…and is kept, never counted as a failure",
    !!pausedEntry && pausedEntry.attempts === 0 && !pausedEntry.last_error,
    JSON.stringify(pausedEntry),
  );
  expect(
    "the app learns it is paused, why, and who to call",
    getStatus().account?.paused_reason === "November not paid" &&
      getStatus().account?.support_phone === "+254700123456",
  );
  expect(
    "…and remembers it, so switching the internet off does not unpause the till",
    (await metaGet<{ shop_status: string }>(META_KEYS.account))?.shop_status === "paused",
  );
  const readsWhilePaused = restReads;
  kick();
  await new Promise((r) => setTimeout(r, 300));
  expect(
    "while paused it does not keep pulling (and so cannot empty the phone)",
    restReads === readsWhilePaused,
    `${restReads - readsWhilePaused} reads`,
  );

  shopPaused = false;
  kick();
  expect("resumed, the held save goes through at once", await waitFor(() => sent(whilePaused), 5000));
  expect("…and the app knows it is active again", getStatus().account?.shop_status === "active");

  console.log(failures ? `\n${failures} PUSH CHECK(S) FAILED` : "\nALL PUSH CHECKS PASSED");
  process.exit(failures ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
