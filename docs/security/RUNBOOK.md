# When something goes wrong

Written for: whoever is responsible for Duka Lite when an incident happens.
Read it once now, while nothing is wrong. Fill in the contacts table today.

The order is always the same: **contain, find out, tell, record, fix for good.**
Do not delete anything while finding out — logs and rows are the evidence.

---

## Contacts — fill in now

| Who | For what | How |
|---|---|---|
| You | Everything below | [phone], [email] |
| A second person who can act if you cannot | Same | [name], [phone] |
| Lawyer | Whether and how to notify | [name], [phone] |
| Office of the Data Protection Commissioner (ODPC) | Breach notification | odpc.go.ke — breach notification is filed online |
| Supabase support | Database, auth | supabase.com/support (dashboard → Support) |
| Vercel support | The website | vercel.com/help |
| Domain registrar for logiqshop.co.ke | The domain | [registrar], [account email] |
| Each client shop's owner | Telling them | Keep a list: shop, owner, phone |

---

## 1. Contain: pick the case that fits

### A cashier's account is misused, or a cashier leaves on bad terms
1. In the app: **Settings → staff → Remove.** They are cut off at once, on
   every phone, even one still signed in. Their past records stay.
2. Check **Manage → Activity log** and **Reports → Sales to check** for what
   they did recently.
3. Their phone still holds up to two months of the shop's records offline.
   If the phone belongs to the shop, take it back.

### The owner's account is taken over
1. Supabase → **Authentication → Users** → the owner → **Send password
   recovery**, or set a new password, and sign in again.
2. Look at **Manage → Activity log**: staff added, prices changed, unsent
   work given up on.
3. If a staff member was added by the intruder, remove them.

### A secret may have leaked (database password, backup passphrase, a key)
Which secret matters:

| Leaked | Danger | Do this |
|---|---|---|
| Database password (`SUPABASE_DB_URL`) | Full read/write of every shop | Database → Settings → **Reset database password**; update the `SUPABASE_DB_URL` GitHub secret |
| `service_role` / secret API key | Full read/write, bypasses every rule | Settings → **API Keys** → roll/revoke it. (The app never uses it; it should not exist anywhere.) |
| Backup passphrase | Anyone who also has the backups can read them | New passphrase in the `BACKUP_PASSPHRASE` secret; old backups expire within 30 days — delete them sooner from Actions if needed |
| Anon / publishable key | **None on its own** — every browser already has it; the database rules protect the data | Nothing urgent. Rotate only as part of a wider rotation |
| GitHub account | Code, and the encrypted backups | Change password, check **Settings → Sessions**, MFA on, review the repos' **Settings → Secrets** and recent commits |
| Vercel account | Someone could deploy a fake till | Change password, MFA on, check **Deployments** for anything you did not push; roll back (below) |

Rotating the **JWT signing key** (Settings → JWT Keys) signs *everyone* out
everywhere. Shops can keep selling offline and resend when they sign in again,
but do it only if a key that signs tokens has actually leaked.

### A bad release (the site is broken or behaves strangely)
Vercel → the project → **Deployments** → the last good one → **⋯ → Promote
to Production** (instant rollback). Do this for each of the three Vercel
projects that serve the app. Phones pick up the rolled-back version on their
next open.

### Data in the database is wrong or destroyed
1. Stop: do not run more SQL "to fix it" until you know what happened.
2. Note the time it went wrong.
3. Restore from the last good backup **into a new project** (see
   `docs/security/BACKUPS.md`), compare, and only then decide whether to switch the
   app over or to copy specific rows back.

### A phone is lost or stolen
- **It is a cashier's:** remove them (above) and add them again with a new
  email when they have a new phone. Anything that phone had not sent is lost.
- **It is the owner's:** change the owner's password (above).
- Either way the phone holds the shop's recent records, including any patient
  names in a chemist. A phone **with a screen lock** is the protection here —
  see the dashboard checklist.

---

## 2. Find out

Write down, as you learn it:
- **What** happened, and **when** (first sign, and when it actually began).
- **Which shops**, and **whose data**: owners, staff, customers, patients.
- **What kind of data**: names and phone numbers; debts; patient names and
  prescriptions (health data — the most serious).
- Was it **seen or taken** by someone not allowed to (a breach), or only
  **broken** (an outage)?

Where to look: Supabase → **Logs** (API, Auth, Postgres), Vercel →
**Logs**, the app's **Activity log** and **Sales to check**, GitHub →
**Settings → Security log**.

---

## 3. Tell — the law has deadlines

From the Data Protection Act 2019, **section 43** (checked against the Act's
text; confirm the current position with your lawyer):

- When personal data has been **accessed or taken by someone not authorised,
  with a real risk of harm**, the **data controller** must notify the **Data
  Commissioner within 72 hours** of becoming aware. A later notification
  must give the reasons for the delay.
- A **data processor** must tell the **controller without delay, and where
  reasonably practicable within 48 hours**.
- The controller must also tell the **affected people in writing** within a
  reasonably practical period. This is not required where appropriate
  safeguards, such as encryption of the affected data, were in place.
- The notice must cover: what happened; what has been and will be done; what
  the person should do to protect themselves; who did it, if known; and who
  to contact.

**Who is who here:**
- For **customers' and patients' data** kept by a shop, **the shop is the
  controller** and you (as the provider of Duka Lite) are its **processor**.
  So: tell each affected shop within 48 hours, with everything you know. They
  notify the Commissioner and their customers. Offer to draft it for them.
- For **owners' and staff accounts** (names, emails, passwords), **you are the
  controller**: you notify the Commissioner within 72 hours.

### A message to an affected shop (adapt it)

> On [date] we found that [what happened]. It affected your shop's [which
> records — e.g. customer names and phone numbers]. It began on [date] and was
> stopped on [date]. We have [what was done]. Under the Data Protection Act
> you, as the controller of your customers' data, may need to notify the Data
> Commissioner within 72 hours of today; we will help you do it and give you
> anything you need. Contact: [name, phone].

---

## 4. Record

Keep an incident note (section 43(8) requires the controller to record the
facts, the effects and the remedial action), even for incidents that turn out
not to need notifying:

```
Date found:
What happened:
When it started / ended:
Shops and data affected:
Notified (who, when):
What was done:
What changes so it cannot happen again:
```

---

## 5. Fix for good

Change what allowed it, add a test that would have caught it (as
`test/security.test.mjs` does for the database rules), and update this runbook.
