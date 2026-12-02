# Personal data in Duka Lite — inventory, and questions for a lawyer

Written for: the business that provides Duka Lite, and the advocate who reviews
its data-protection position. **Not legal advice** — it is the factual picture
a lawyer needs, with the provisions of the Data Protection Act 2019 (DPA) that
look relevant, read from the Act's text on the ODPC website, and the ODPC's
registration guidance note. Confirm all of it with an advocate.

Last checked against the code: 2 December 2026.

---

## 1. Who is who

| Data | Controller (decides why it is kept) | Processor (keeps it for them) |
|---|---|---|
| A shop's **customers** (credit, debts) | The shop | The provider of Duka Lite |
| A chemist's **patients** (dispensing register) | The chemist | The provider of Duka Lite |
| A shop's **suppliers** | The shop | The provider of Duka Lite |
| **Owners' and staff accounts** (name, email, password) | The provider of Duka Lite | — |

The provider's own sub-processors are listed in section 4.

## 2. What is kept

| Who it is about | What | Sensitive? | Why |
|---|---|---|---|
| **Shop owners and staff** | Full name, email, role, shop; password (stored only as a hash by Supabase Auth); sign-in records (time, IP address, device) | No | To run their account and attribute every sale, count and change to the person who made it |
| | Who did what: every sale, stock change, cash count, expense, refund carries the staff member's id. The activity log (`activity_log`) records price changes, staff changes and unsent work given up on, with their id, email and name | No | Accountability inside the shop — the point of the app |
| **Customers on credit** | Name, phone number (optional), credit limit, free-text note; every charge and payment (amount, date, M-Pesa code); reminders sent (date, channel, promised date, note) | No, but financial | To keep the shop's debt ledger and chase it |
| **Patients** (chemists only) | Patient name, phone (optional), prescriber, prescription reference, note — linked to the sale, so **which medicines they were given** | **Yes — health data** (DPA s.2) | The dispensing register for prescription-only medicines |
| **Suppliers** | Name, phone, note (often a sole trader, so a person) | No | Purchases and what the shop owes |
| **Anyone paying by M-Pesa** | The M-Pesa confirmation code on the sale | No, but it identifies a payment, which identifies a payer in the M-Pesa statement | Reconciling the till against M-Pesa |
| **Anyone named in a note** | Free text typed by staff | Could be anything | Notes fields cannot be controlled; staff guidance matters |

No national ID numbers, dates of birth, card numbers or locations are collected.

## 3. Where it is, and for how long

| Place | What | How long today |
|---|---|---|
| **Supabase database** — region: **[CHECK: Supabase → Settings → General → Region]** | Everything above | **Indefinitely.** Ledgers are append-only by design; there is no deletion or retention rule yet |
| **Each shop phone** (browser storage, not encrypted by the app) | That shop's records for the **last 62 days**; older periods fetched for a report are kept **24 hours** | Until pruned, or until **Sign out** wipes it |
| **Encrypted backups** — GitHub Actions artifacts (GitHub, USA) | Everything, AES-256 encrypted | **30 days**, then deleted automatically |
| **Vercel** (USA) | Serves the app's pages only. Holds request logs: IP address, browser, page | Vercel's log retention for the plan |
| **Supabase logs** | API, sign-in and database logs (IP addresses, emails on sign-in) | Supabase's log retention for the plan |
| **Email provider** (once set up for confirmations) — [name, country] | Staff email addresses and the emails sent to them | Provider's retention |
| **WhatsApp** | A debt reminder is opened in the **shop's own WhatsApp** for the shop to send; Duka Lite sends nothing itself | WhatsApp/Meta's terms, under the shop's own account |

## 4. Sub-processors (other companies that handle the data)

| Company | Role | Where |
|---|---|---|
| Supabase Inc. | Database, sign-in | [the project's region] |
| Vercel Inc. | Hosting the app's pages | Global edge network; USA company |
| GitHub Inc. (Microsoft) | Source code; encrypted backups | USA |
| [Email provider] | Sending confirmation and password-reset emails | [country] |

## 5. What the Act appears to require here

**Transfer out of Kenya (s.48, s.49).** Supabase has no data centre in Kenya, so
the database is outside Kenya. Section 48 allows transfer with proof of
appropriate safeguards to the Data Commissioner, or where necessary (for
example, to perform a contract). **Section 49(1): "The processing of sensitive
personal data out of Kenya shall only be effected upon obtaining consent of a
data subject and on obtaining confirmation of appropriate safeguards."** The
dispensing register is health data, i.e. sensitive. **As built, a chemist's
patient data is processed outside Kenya with no consent captured.** This is the
most important open question.

**Health data (s.46).** Health data may only be processed by or under the
responsibility of a health care provider, or by a person under a legal duty of
professional secrecy. The chemist is the health care provider; the provider of
Duka Lite processes it under the chemist's responsibility — which needs to be
written down in the terms (a processing agreement).

**Impact assessment (s.31).** Required before processing likely to result in
high risk. Health data in a multi-shop cloud database is the textbook case.

**Retention (s.39).** Keep personal data only as long as reasonably necessary,
unless required by law, then delete or anonymise. Today nothing is ever
deleted.

**Breach notification (s.43).** Controller to the Data Commissioner within 72
hours; processor to the controller without delay and where reasonably
practicable within 48 hours. See `docs/security/RUNBOOK.md`.

**Registration with the ODPC.** From the ODPC's *Guidance Note on
Registration*: entities processing data for **"health administration and
provision of patient care"** must register **regardless of turnover or number
of employees**. Others must register if annual turnover or revenue is **KES 5
million or more, or they have more than 10 employees**. Micro and small
entities pay **KES 4,000** to register and **KES 2,000** to renew; a
certificate lasts **two years**. So: **every chemist using the app likely must
register as a controller.** Whether the provider must register as a processor
now (below the threshold, but processing patient-care data) is a question for
the lawyer.

## 6. Gaps in the product (things the app does not yet do)

1. **No consent for patient data leaving Kenya** — see s.49 above. Options for
   the lawyer to choose between: (a) a consent line read to the patient and a
   tick box on the dispensing form, recorded on the record; (b) move the
   database to infrastructure in Kenya; (c) stop storing patient names in the
   cloud at all.
2. **No retention rule.** Nothing is deleted. Needs a decided period per kind
   of data (tax law, pharmacy rules), then a job that anonymises what is past it.
3. **No way to answer a person's request** to see, correct or delete their data
   (ss. 26, 40). Customers' names can be edited; nothing can be exported per
   person or erased. The append-only ledgers mean erasure must be
   anonymisation (replace the name), not deletion.
4. **The phone copy is not encrypted by the app.** It relies on the phone's own
   screen lock (see `docs/security/DASHBOARD_CHECKLIST.md`).
5. **No published privacy notice or terms** yet. Drafts are in
   `docs/legal/PRIVACY_POLICY_DRAFT.md` and `docs/legal/TERMS_DRAFT.md`, plus
   `SHOP_NOTICE_TEMPLATE.md` for shops to tell their own customers and patients.

## 7. Questions for the advocate

1. Does s.49 apply to a chemist's dispensing register held by Supabase outside
   Kenya, and if so, what consent wording and record will satisfy it — or do we
   need hosting in Kenya?
2. Do the drafts correctly make each shop the controller and the provider its
   processor, and is the processing agreement in the terms enough under s.42?
3. Must the provider register with the ODPC now, as a processor of
   patient-care data, though below the turnover threshold?
4. What retention periods apply to: sales and ledgers (tax); the dispensing
   register (Pharmacy and Poisons Board); customer debt records; staff records;
   the activity log?
5. Is an impact assessment (s.31) required of the provider, of each chemist,
   or both — and can one template serve every chemist?
6. Is a shop's debt ledger, and its use to send reminders, within any
   restriction (direct marketing s.37, or credit reporting rules)?
7. Do the transfers to Vercel and GitHub (USA) need anything beyond s.48 and the
   processing agreement?
