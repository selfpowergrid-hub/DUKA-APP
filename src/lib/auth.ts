"use client";

import { clearLocalData, db, META_KEYS, metaGet, metaSet } from "./db";
import { ephemeralSupabase, supabase } from "./supabase";
import { KENYA_PHONE, toKenyaE164 } from "./phone";
import { isShopPaused, myAccountStatus, type AccountStatus } from "./admin";
import { getStatus, isAuthLoss, kick, MAX_ATTEMPTS, pullAll, retryNow } from "./sync";
import type { Session, StaffMember, UserRole } from "./types";

/**
 * Auth, offline-first.
 *
 * Supabase cannot mint a session with no network, so the FIRST sign-in on a
 * device must be online. After that we boot from the session cached in
 * IndexedDB and never await the network to decide who is signed in. An expired
 * token while offline does not throw an attendant out mid-shift — the till
 * keeps working and sync resumes when a real session comes back.
 */

export async function cachedSession(): Promise<Session | null> {
  return (await metaGet<Session>(META_KEYS.session)) ?? null;
}

export async function signIn(email: string, password: string): Promise<Session> {
  const sb = supabase();
  const { data, error } = await sb.auth.signInWithPassword({
    email: email.trim().toLowerCase(),
    password,
  });
  if (error) throw new Error(friendlyAuthError(error.message));
  if (!data.user) throw new Error("Sign in failed");

  const previous = await cachedSession();
  if (previous && previous.user_id !== data.user.id) {
    // Different person on this handset: their shop's data must not leak.
    await clearLocalData();
  }

  let session: Session;
  try {
    session = await loadProfile(data.user.id, data.user.email ?? email);
  } catch (err) {
    if (err instanceof Error && isShopPaused(err.message)) {
      // The password was right; the shop is paused. Ask the one question a
      // paused shop may still ask — why, and who to call — then let go of the
      // sign-in, since nothing else will answer it.
      const account = await myAccountStatus().catch(() => null);
      await sb.auth.signOut({ scope: "local" }).catch(() => {});
      throw new ShopPausedError(err.message, account);
    }
    throw err;
  }
  await metaSet(META_KEYS.session, session);
  await pullAll(session);
  return session;
}

/**
 * Sign-in refused because the provider has paused this shop (0023). Carries
 * what the sign-in page shows instead of one red line: the shop, the reason,
 * and who to contact. Only someone with the right password gets this far —
 * a wrong one is still just "wrong email or password".
 */
export class ShopPausedError extends Error {
  readonly account: AccountStatus | null;
  constructor(message: string, account: AccountStatus | null) {
    super(message);
    this.name = "ShopPausedError";
    this.account = account;
  }
}

export async function signUpOwner(args: {
  email: string;
  password: string;
  shopName: string;
  fullName: string;
  /** Already in the one accepted form, "+254" and nine digits. */
  phone: string;
}): Promise<Session> {
  if (!KENYA_PHONE.test(args.phone)) {
    throw new Error("Enter your phone number: +254 and the nine digits after it.");
  }
  const sb = supabase();
  const emailClean = args.email.trim().toLowerCase();
  const { data, error } = await sb.auth.signUp({
    email: emailClean,
    password: args.password,
    options: {
      // The phone is copied onto the account by the database (0022).
      data: { shop_name: args.shopName.trim(), full_name: args.fullName.trim(), phone: args.phone },
    },
  });
  if (error) throw new Error(friendlyAuthError(error.message));

  // Supabase returns a user with an empty identities array when email enumeration
  // protection is enabled and the email is already registered.
  if (data?.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
    throw new Error("This email is already registered. Please sign in instead.");
  }

  // If a session was returned directly, save and return it immediately
  if (data.user && data.session) {
    const session = await loadProfile(data.user.id, data.user.email ?? emailClean);
    await metaSet(META_KEYS.session, session);
    await pullAll(session);
    return session;
  }

  // Otherwise, automatically log in with the credentials without requiring email confirmation click
  return await signIn(emailClean, args.password);
}

export async function resendConfirmationEmail(email: string): Promise<void> {
  const sb = supabase();
  const { error } = await sb.auth.resend({
    type: "signup",
    email: email.trim().toLowerCase(),
  });
  if (error) throw new Error(friendlyAuthError(error.message));
}

async function loadProfile(userId: string, email: string): Promise<Session> {
  const sb = supabase();
  // `*` rather than a column list: is_active arrives with migration 0018, and
  // naming it would break sign-in on a database that has not had it yet.
  const { data, error } = await sb
    .from("users")
    .select("*, shops(name)")
    .eq("id", userId)
    .single();

  // A paused shop (0023) is refused by the server with its own message. Say
  // that — not "not linked to a shop", which would send them hunting.
  if (error && isShopPaused(error.message)) throw new Error(error.message);
  if (error || !data) {
    throw new Error(
      "Your account is not linked to a shop yet. If the owner has just added you, open the confirmation email first — otherwise ask the shop owner to add you.",
    );
  }
  if (data.is_active === false) {
    throw new Error("The shop owner has removed your access to this shop. Ask them if this is a mistake.");
  }

  const shop = data.shops as unknown as { name: string } | { name: string }[] | null;
  const shopName = Array.isArray(shop) ? (shop[0]?.name ?? "Duka") : (shop?.name ?? "Duka");

  return {
    user_id: data.id as string,
    shop_id: data.shop_id as string,
    shop_name: shopName,
    role: data.role as UserRole,
    full_name: (data.full_name as string | null) ?? null,
    email,
    phone: (data.phone as string | null | undefined) ?? null,
  };
}

/**
 * Sign in again WITHOUT signing out: the way back when the server has stopped
 * recognising this device but there is unsent work on it.
 *
 * Signing out would erase that work, and the login page is unreachable while
 * the app holds a cached session — so before this existed there was no safe
 * way out at all. This keeps everything local, refreshes the server's token,
 * and lets the queue go. It refuses a DIFFERENT account (local data belongs to
 * the cached one, and must never be sent as someone else) and an account that
 * is no longer part of the same shop.
 */
/**
 * Your own name, and — owners only — the shop's.
 *
 * Online only, on purpose: a name is read by other phones and printed on
 * reports, so it is written to the server first and only then to this
 * device. The database allows a user exactly this one column of their own
 * row (0021); the shop name is owner-only by its policy.
 */
export async function updateMyDetails(args: {
  fullName: string;
  shopName?: string;
  /** Any way it was typed; stored as "+254" and nine digits. */
  phone?: string;
}): Promise<Session> {
  const session = await cachedSession();
  if (!session) throw new Error("Not signed in on this device.");
  if (typeof navigator !== "undefined" && !navigator.onLine) {
    throw new Error("Saving your details needs the internet. Connect and try again.");
  }

  const name = args.fullName.trim().replace(/\s+/g, " ");
  if (!name) throw new Error("Enter your name.");
  if (name.length > 80) throw new Error("That name is too long — 80 characters at most.");

  const sb = supabase();
  if (name !== (session.full_name ?? "")) {
    const { data, error } = await sb
      .from("users")
      .update({ full_name: name })
      .eq("id", session.user_id)
      .select("id");
    if (error) throw new Error(friendlyAuthError(error.message));
    if (!data || data.length === 0) {
      throw new Error("The server did not accept the change. Sign in again and retry.");
    }
  }

  let phone = session.phone ?? null;
  if (args.phone !== undefined) {
    const typed = args.phone.trim();
    if (!typed) {
      if (phone) throw new Error("Enter your phone number — it cannot be left empty once set.");
    } else {
      const p = toKenyaE164(typed);
      if (!p) throw new Error("Enter your phone number: +254 and the nine digits after it.");
      if (p !== phone) {
        const { data, error } = await sb
          .from("users")
          .update({ phone: p })
          .eq("id", session.user_id)
          .select("id");
        if (error) {
          throw new Error(
            /phone/.test(error.message) && /column|schema/.test(error.message)
              ? "The shop's database needs an update before a phone number can be saved (migration 0022)."
              : friendlyAuthError(error.message),
          );
        }
        if (!data || data.length === 0) {
          throw new Error("The server did not accept the change. Sign in again and retry.");
        }
      }
      phone = p;
    }
  }

  let shopName = session.shop_name;
  if (args.shopName !== undefined && session.role === "owner") {
    const s = args.shopName.trim().replace(/\s+/g, " ");
    if (!s) throw new Error("Enter the shop's name.");
    if (s.length > 120) throw new Error("That shop name is too long — 120 characters at most.");
    if (s !== session.shop_name) {
      const { data, error } = await sb
        .from("shops")
        .update({ name: s })
        .eq("id", session.shop_id)
        .select("id");
      if (error) throw new Error(friendlyAuthError(error.message));
      if (!data || data.length === 0) {
        throw new Error("The server did not accept the shop name. Sign in again and retry.");
      }
    }
    shopName = s;
  }

  const next: Session = { ...session, full_name: name, shop_name: shopName, phone };
  await metaSet(META_KEYS.session, next);
  // So this phone's reports and "Selling today" show the new name at once.
  await db.staff.update(session.user_id, { full_name: name }).catch(() => {});
  return next;
}

export async function reauthenticate(password: string): Promise<Session> {
  const cached = await cachedSession();
  if (!cached) throw new Error("Not signed in on this device.");
  if (!password) throw new Error("Enter your password.");

  const sb = supabase();
  const { data, error } = await sb.auth.signInWithPassword({
    email: cached.email.trim().toLowerCase(),
    password,
  });
  if (error) throw new Error(friendlyAuthError(error.message));
  if (!data.user) throw new Error("Sign in failed");

  if (data.user.id !== cached.user_id) {
    // Same email, different account: it was deleted and created again. The
    // work on this device belongs to the old one. Leave everything as it is.
    await sb.auth.signOut({ scope: "local" }).catch(() => {});
    throw new Error(
      "This email now belongs to a different account than the one this device was used with. " +
        "Nothing has been changed. Ask for help before signing out.",
    );
  }

  const profile = await loadProfile(data.user.id, data.user.email ?? cached.email);
  if (profile.shop_id !== cached.shop_id) {
    await sb.auth.signOut({ scope: "local" }).catch(() => {});
    throw new Error("This account is no longer part of the same shop. Nothing has been changed.");
  }

  // Role or names may have changed while the sign-in was lapsed.
  await metaSet(META_KEYS.session, profile);
  // Anything waiting goes now, not at the next poll.
  await retryNow();
  kick();
  return profile;
}

export async function signOut(): Promise<void> {
  const all = await db.outbox.toArray();
  if (all.length > 0) {
    // A permanently-stuck item (a duplicate name, a write RLS refused) will
    // never clear no matter how long the shop waits online — telling the
    // owner to "connect to the internet" for one of those is a dead end.
    // Distinguish it from genuinely pending work so the message points
    // somewhere that actually helps.
    // Items held back only because the sign-in lapsed are not "rejected" —
    // pointing the owner at Settings, where the only button discards them,
    // is how unsent sales get thrown away.
    if (all.some((e) => e.last_error && isAuthLoss(e.last_error)) || getStatus().authExpired) {
      throw new Error(
        `${all.length} item${all.length === 1 ? " is" : "s are"} waiting because your sign-in expired. ` +
          `Sign in again at the top of the screen and they will send — do not discard them.`,
      );
    }
    const stuck = all.filter((e) => e.attempts >= MAX_ATTEMPTS);
    const pending = all.length - stuck.length;

    if (pending > 0 && stuck.length > 0) {
      throw new Error(
        `${pending} item${pending === 1 ? "" : "s"} still syncing and ${stuck.length} the ` +
          `server would not accept. Connect to the internet, then resolve the rejected ones ` +
          `in Settings → Sync before signing out.`,
      );
    }
    if (stuck.length > 0) {
      throw new Error(
        `${stuck.length} item${stuck.length === 1 ? "" : "s"} the server would not accept. ` +
          `Resolve them in Settings → Sync before signing out — they will not clear by waiting.`,
      );
    }
    throw new Error(
      `${pending} item${pending === 1 ? "" : "s"} still waiting to sync. Connect to the internet before signing out.`,
    );
  }
  try {
    await supabase().auth.signOut();
  } catch {
    /* already offline; local wipe below is what matters */
  }
  await clearLocalData();
}

/** Owner-only: invite an attendant by email. Requires connectivity. */
export async function inviteAttendant(email: string, fullName: string): Promise<void> {
  const { error } = await supabase().rpc("create_attendant", {
    p_email: email.trim().toLowerCase(),
    p_full_name: fullName.trim() || null,
  });
  if (error) throw new Error(error.message);
}

/**
 * Owner-only: add a cashier with a password the owner chooses.
 *
 * Returns "reinstated" when the email belongs to someone this shop removed
 * earlier — they are back, with their own old password, and no new account is
 * made. Otherwise the account is created; whether the cashier can sign in at
 * once or must first open a confirmation email depends on the database
 * (migration 0019), so the caller reads the roster to find out.
 */
export async function createStaffMember(args: {
  email: string;
  password: string;
  fullName: string;
}): Promise<"created" | "reinstated"> {
  const emailClean = args.email.trim().toLowerCase();
  const nameClean = args.fullName.trim();

  // 1. Pre-register the invite in the shop
  const { data: outcome, error: inviteErr } = await supabase().rpc("create_attendant", {
    p_email: emailClean,
    p_full_name: nameClean || null,
  });
  if (inviteErr) throw new Error(friendlyAuthError(inviteErr.message));
  // Before 0018 the call returns nothing; that is always a fresh invite.
  if (outcome === "reinstated") return "reinstated";

  // 2. Provision account with password using an ephemeral client so owner stays logged in
  const ep = ephemeralSupabase();
  const { data, error: signErr } = await ep.auth.signUp({
    email: emailClean,
    password: args.password,
    options: {
      data: { full_name: nameClean },
    },
  });

  if (signErr) {
    throw new Error(friendlyAuthError(signErr.message));
  }

  if (data?.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
    // Usually a cashier added earlier who has not opened their confirmation
    // email yet (Supabase has just sent it again). If not, the owner should
    // know an account with this address exists that is not theirs.
    throw new Error(
      "An account with this email already exists. If you added them before, they need to open the confirmation email (it has been sent again). If you did not, remove the invitation below.",
    );
  }
  return "created";
}

/** Owner-only: fetch active staff roster and pending invites. */
export async function fetchShopStaff(): Promise<StaffMember[]> {
  const { data, error } = await supabase().rpc("get_shop_staff");
  if (error) throw new Error(friendlyAuthError(error.message));
  return (data as StaffMember[]) ?? [];
}

/** Owner-only: remove an attendant from the shop. */
export async function removeStaffMember(userId: string): Promise<void> {
  const { error } = await supabase().rpc("remove_attendant", {
    p_user_id: userId,
  });
  if (error) throw new Error(friendlyAuthError(error.message));
}

/** Owner-only: revoke a pending invitation. */
export async function revokeStaffInvite(email: string): Promise<void> {
  const { error } = await supabase().rpc("revoke_invite", {
    p_email: email.trim().toLowerCase(),
  });
  if (error) throw new Error(friendlyAuthError(error.message));
}

function friendlyAuthError(message: string): string {
  const m = message.toLowerCase();
  if (m.includes("invalid login credentials")) return "Wrong email or password.";
  if (m.includes("email not confirmed")) return "Check your email and confirm the account first.";
  if (
    m.includes("already registered") ||
    m.includes("already exists") ||
    m.includes("user_already_exists") ||
    m.includes("email address is already registered") ||
    m.includes("user with this email already exists")
  ) {
    return "This email is already registered. Please sign in instead.";
  }
  if (m.includes("failed to fetch") || m.includes("network")) {
    return "No internet. The first sign-in on a phone needs a connection.";
  }
  if (m.includes("belongs to another shop")) {
    return "This email is already used by an account in another shop. Use a different email for this cashier.";
  }
  if (m.includes("invited by another shop")) {
    return "Another shop has already invited this email. Use a different email for this cashier.";
  }
  if (m.includes("already on your staff")) return "This person is already on your staff.";
  if (m.includes("valid email")) return "Enter a valid email address.";
  if (m.includes("rate limit") || m.includes("too many")) {
    return "Too many attempts. Wait a few minutes and try again.";
  }
  return message;
}
