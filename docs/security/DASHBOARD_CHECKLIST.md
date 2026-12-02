# Settings only you can change

Written for: the owner of the Supabase, Vercel, GitHub and domain accounts.

These live in web dashboards, not in the code, so no commit can set them.
Tick each one off. **Bold** items are the ones the pre-launch checklist marks
*Must*. The order puts the most damaging gaps first.

## Every account: two-step sign-in (MFA)

Whoever gets into one of these accounts gets every shop's data, or the power
to put a fake till in front of every cashier.

- [ ] **Supabase** — supabase.com → your avatar → Account → **Security → Multi-factor authentication**
- [ ] **GitHub** — Settings → **Password and authentication → Two-factor authentication**
- [ ] **Vercel** — Account Settings → **Authentication → Two-Factor Authentication**
- [ ] **Domain registrar** for logiqshop.co.ke — and turn on **registrar lock** if offered
- [ ] **The email account** all of the above send password resets to. It is the master key to the rest.
- [ ] An authenticator app (not SMS) where there is a choice, with the recovery codes stored **off** the phone.

## Supabase (project → …)

- [ ] **Authentication → Emails → SMTP Settings: a real sender** (Resend, Brevo, …).
      The built-in sender only delivers to members of your Supabase team, so
      today cashiers get no confirmation and no password-reset emails.
      Needed before migration 0019.
- [ ] **Authentication → Sign In / Providers → Email → "Confirm email" ON.**
      Needed for 0019.
- [ ] Same page: **Minimum password length 8** (the app now asks for 8), and
      **Secure email change** ON.
- [ ] **Authentication → URL Configuration.** Site URL
      `https://www.logiqshop.co.ke`. Redirect URLs: only
      `https://www.logiqshop.co.ke/**` and `https://duka-moja.vercel.app/**`
      (plus `http://localhost:3000/**` if you still develop locally). Remove
      anything else — a stray entry lets a sign-in link land on someone else's site.
- [ ] **Authentication → Rate Limits.** Read them; the defaults are reasonable.
      Lower "emails per hour" only if you see abuse.
- [ ] **Advisors → Security Advisor.** Open it and send me a screenshot of
      anything it lists; each one gets fixed or a written reason.
- [ ] **Database → Settings → SSL Configuration → Enforce SSL** on.
- [ ] **Settings → General → Region.** Write down where the data is stored
      (e.g. `eu-west-1`, Ireland). The lawyer needs it — see
      `docs/legal/DATA_INVENTORY.md`.
- [ ] **Organization → Team.** Only people who need it; remove anyone who has left.
- [ ] **Never** paste the `service_role` / secret key into the app, a chat, or
      a file in the repository. The app does not need it.

## GitHub

- [ ] All three repositories (DUKALITE, DUKA-APP, DUKA-MOJA) are **Private**.
- [ ] **Backups** set up in one of them — `docs/security/BACKUPS.md`.
- [ ] Each repository → **Settings → Code security → Dependabot alerts: on.**
      Free. It emails you when a package the app uses has a known hole
      (Next.js had several critical ones in the version this app ran until
      2 December 2026).
- [ ] **Settings → Collaborators**: only people who need it.
- [ ] Consider keeping just one repository. Three copies of the code mean
      three places to secure, and three Vercel projects deploying production.

## Vercel

- [ ] Each project → **Settings → Deployment Protection → Vercel
      Authentication: Standard Protection** (or stronger). Preview deployments
      talk to the **live** database; they should not be open to the world.
- [ ] Remove projects and domains you no longer use (`dukalite.vercel.app`
      already serves nothing). Fewer doors.
- [ ] **Settings → Environment Variables**: only the two `NEXT_PUBLIC_SUPABASE_…`
      values. Nothing secret belongs here — this app has no server.
- [ ] **Team / Members**: only people who need it.

## The shops' phones

Each phone keeps the shop's last two months of records, offline, so a till
that is not locked is an open ledger — and in a chemist, a list of patients.

- [ ] Every shop phone has a **screen lock** (PIN or fingerprint), and locks
      itself after a minute or two.
- [ ] One person per phone where possible, and **Sign out** on a shared phone
      before handing it over (signing out wipes the phone's copy).
- [ ] Owners know that removing a cashier (Settings → staff) cuts that phone
      off at once.

## Each time someone leaves

- [ ] Remove them in the app (Settings → staff).
- [ ] Remove them from Supabase, GitHub and Vercel teams if they were in any.
- [ ] If they knew a shared password or the backup passphrase: change it
      (see `docs/security/RUNBOOK.md`).
