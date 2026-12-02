# Backups

Written for: whoever runs Duka Lite's database (today, the owner of the Supabase project).

## Why this exists

Supabase's **free plan keeps no backups**. If the database is damaged by a bad
migration, deleted by mistake, or the Supabase account is lost, every shop's
sales, debts and dispensing register go with it. Phones hold only their own
last two months, and only what they have not yet pruned.

So a GitHub Action (`.github/workflows/backup.yml`) makes one every night.

## What it does, every night at 03:30 Nairobi time

1. **Dumps** the database in three parts, the way Supabase's own guide does it:
   roles, schema and data (`supabase db dump`).
2. **Encrypts** them into one file, `duka-backup-YYYY-MM-DD_HHMM.tar.gz.gpg`
   (AES-256, with your passphrase). The dump contains patient names, customer
   phone numbers and password hashes, so it never leaves the runner unencrypted.
3. **Keeps** that file for **30 days** as a private artifact of the workflow run.
   It is *not* committed to git: git history keeps everything forever, and a
   leaked repository would leak every backup ever made.
4. **Proves it restores** by loading it into a throwaway Supabase database on
   the runner and counting the rows. The run's summary shows the counts (never
   the contents). If loading fails, the run goes red and GitHub emails you.
   The backup is saved *before* this check, so a failed check never costs the
   backup itself.

## Setting it up (once, about 10 minutes)

Do this in **one** of the three GitHub repositories (DUKA-MOJA is the one
`main` tracks). The other two skip quietly because they have no secrets.

1. **Get the connection string.** Supabase → your project → **Connect** →
   **Session pooler** (GitHub's runners only speak IPv4, and the direct
   connection is IPv6). It looks like:
   `postgresql://postgres.<project-ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres`.
   Put your **database password** where `[YOUR-PASSWORD]` is. If you do not know
   it: Database → Settings → **Reset database password** (the app does not use
   it, so resetting is safe).
2. **Choose a passphrase.** At least five random words. **Write it down
   somewhere that is not this GitHub account or this computer** (a password
   manager, or on paper in a safe place). Without it the backups cannot be
   opened, by anyone, ever. If someone gets it *and* the GitHub account, they
   can read the backups.
3. **Add both as secrets.** GitHub → the repository → **Settings → Secrets and
   variables → Actions → New repository secret**:
   - `SUPABASE_DB_URL` = the connection string from step 1
   - `BACKUP_PASSPHRASE` = the passphrase from step 2
4. **Run it once now.** **Actions → Database backup → Run workflow.** After a
   few minutes it should be green, with the row counts in the summary and a
   `duka-backup-…` file under **Artifacts**.

If it fails, send a screenshot of the red step; the first run is where
connection-string and version problems show up.

## Restoring

### Opening a backup

Download the artifact from the run (Actions → the run → Artifacts). GitHub
gives you a `.zip` holding the `.gpg` file. In **Git Bash**:

```sh
unzip duka-backup-2026-12-03_0030.zip
gpg -d duka-backup-2026-12-03_0030.tar.gz.gpg | tar -xz
# -> roles.sql  schema.sql  data.sql
```

### Into a new Supabase project (the real restore)

This is what to do if the live database is lost. It is also the **restore
drill**: do it once now, into a spare project, so the first time is not during
an emergency. The free plan allows two projects.

1. Create a new project (same region as the old one; see `docs/legal/DATA_INVENTORY.md`
   for why the region matters).
2. Get its **Session pooler** connection string, with its password.
3. Run, in Git Bash (needs `psql`; install the PostgreSQL command-line tools if
   it is missing):

   ```sh
   psql --single-transaction --variable ON_ERROR_STOP=1 \
     --file roles.sql \
     --file schema.sql \
     --command 'SET session_replication_role = replica' \
     --file data.sql \
     --dbname "<new connection string>"
   ```

   `session_replication_role = replica` stops the triggers firing while the old
   rows load — otherwise every historical sale would be re-checked and every
   stock movement applied twice.
4. Run `supabase/check_migrations.sql` in the new project: every row should say ok.
5. Point the app at it: change `NEXT_PUBLIC_SUPABASE_URL` and
   `NEXT_PUBLIC_SUPABASE_ANON_KEY` in `.env.local`, commit, push.
6. Re-do the dashboard settings in `docs/security/DASHBOARD_CHECKLIST.md`
   (they live in the project, not the database).

If psql stops with a permission error: Supabase's guide says to comment out
`ALTER ... OWNER TO "supabase_admin"` lines in `schema.sql`, or a
`GRANT "postgres" TO "cli_login_postgres"` line in `roles.sql`, and run again.

### What a backup does NOT cover

- **Anything after 03:30.** A day's work since the last backup is on the
  phones (and in their outboxes until they sync). The nightly time is chosen so
  that most days that window is the quiet hours.
- **The dashboard settings** (SMTP, redirect URLs, rate limits) — redo them.
- **Product photos** are rows in the database, so they *are* covered.

## When to pay instead

Supabase **Pro** keeps daily backups for 7 days, and its point-in-time
recovery add-on restores to any minute. Once real shops depend on this, Pro is
worth it, and this workflow then becomes the second, independent copy — which
is still worth keeping: it lives outside Supabase.
