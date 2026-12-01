/**
 * Push-path timing — when the device has a connection, does a save actually
 * reach the server right away?
 *
 * Three ways it used to wait when it did not need to:
 *   1. a save made while a sync cycle was running was dropped until the next
 *      30-second poll (a cycle includes a full pull, seconds long on 3G);
 *   2. after a dropped connection, entries sat out a backoff of up to five
 *      minutes even once the connection was back;
 *   3. one entry succeeding — proof the network is up — did nothing for the
 *      entries still backing off behind it.
 *
 * Runs the real sync loop against a tiny fake Supabase that can be slowed down
 * or switched "off", so these are about the loop's timing and nothing else.
 *
 * Run: npm run test:push
 */
import "fake-indexeddb/auto";

process.env.NEXT_PUBLIC_SUPABASE_URL = "http://fake-supabase.test";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "fake-anon-key";

import { db, META_KEYS, metaSet } from "../src/lib/db";
import { flush, kick, MAX_ATTEMPTS, outboxEntry, retryNow } from "../src/lib/sync";
import type { Session } from "../src/lib/types";

let failures = 0;
function expect(name: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  console.log(`${ok ? "PASS " : "FAIL "} ${name}${detail ? "  — " + detail : ""}`);
}

const SESSION: Session = {
  user_id: "00000000-0000-4000-8000-000000000001",
  shop_id: "00000000-0000-4000-8000-0000000000aa",
  shop_name: "Duka ya Mama Njeri",
  role: "owner",
  full_name: "Njeri",
  email: "owner@duka.ke",
};
const PRODUCT = "00000000-0000-4000-8000-00000000c0de";

/** Uploads the fake server accepted: the id of each entity sent. */
const sentIds: string[] = [];
let offline = false;
let latencyMs = 0;

async function fakeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  const method = (init?.method ?? "GET").toUpperCase();
  if (offline) throw new TypeError("Failed to fetch");
  if (latencyMs) await new Promise((r) => setTimeout(r, latencyMs));

  if (url.pathname.startsWith("/auth/v1/health")) {
    return new Response(null, { status: 200, headers: { date: new Date().toUTCString() } });
  }
  if (url.pathname.startsWith("/rest/v1/rpc/") && method === "POST") {
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    const first = Object.values(body)[0] as { id?: string } | undefined;
    sentIds.push(String(first?.id ?? ""));
    return new Response("null", { status: 200, headers: { "content-type": "application/json" } });
  }
  // Every read: an empty table. This test is about pushing, not pulling.
  return new Response("[]", {
    status: 200,
    headers: { "content-type": "application/json", "content-range": "*/0" },
  });
}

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
async function queueSave(): Promise<string> {
  n++;
  const m = {
    id: `5eed0000-0000-4000-8000-${String(n).padStart(12, "0")}`,
    product_id: PRODUCT,
    delta: 1,
    reason: "restock",
    created_at: new Date().toISOString(),
  };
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

  // --- 1. a save during a running sync -------------------------------------
  latencyMs = 150; // every request slow, so a cycle is long
  const first = await queueSave();
  const cycle = flush();
  await new Promise((r) => setTimeout(r, 60)); // the cycle is now mid-flight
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

  // --- 2. back online after a dropped connection ---------------------------
  offline = true;
  const dropped = await queueSave();
  await flush();
  const e = await db.outbox.where("entity_id").equals(dropped).first();
  expect(
    "a dropped connection puts the save into backoff, not the bin",
    !!e && e.attempts === 1 && e.next_attempt_at > Date.now(),
  );
  await backOff(dropped); // as if it had failed several times: minutes to wait
  offline = false;
  await flush();
  expect("left alone, a backed-off save waits out its backoff", !sent(dropped));
  await retryNow(); // what the 'online' event and returning to the app now do
  await flush();
  expect("coming back online sends it immediately", sent(dropped));
  await settle();

  // --- 3. one success pulls the rest through --------------------------------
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

  // --- parked entries keep their slow retry ---------------------------------
  const parked = await queueSave();
  await backOff(parked, MAX_ATTEMPTS);
  await retryNow();
  const p = await db.outbox.where("entity_id").equals(parked).first();
  expect(
    "a parked save (a fault the network cannot fix) is not rushed by coming online",
    !!p && p.next_attempt_at > Date.now() + 60_000,
  );

  console.log(failures ? `\n${failures} PUSH CHECK(S) FAILED` : "\nALL PUSH CHECKS PASSED");
  process.exit(failures ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
