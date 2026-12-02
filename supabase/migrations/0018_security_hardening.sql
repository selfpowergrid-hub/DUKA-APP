-- =====================================================================
-- 0018_security_hardening.sql — security review, phase 2
-- =====================================================================
-- Safe to re-run. Paste into the Supabase SQL editor and run once.
--
--   1. Staff are DEACTIVATED, not deleted. Deleting failed for anyone who had
--      ever recorded a sale (every ledger row points at its user), and a
--      ledger that forgets who did what is not a ledger. A removed attendant
--      loses access at once: current_shop_id() stops answering for them, so
--      every policy and every RPC refuses them on their very next request,
--      whatever token their phone still holds.
--   2. One owner can no longer redirect another shop's pending invite into
--      their own shop. Re-adding a removed attendant reinstates them.
--   3. Every sale is checked when it is saved. Lines must equal price x
--      quantity, the total must equal its lines, and a price below the
--      product's list price is noted for the owner. Noted, never refused:
--      the sale happened and the money moved; throwing it away would lose the
--      record of it. Only the owner sees the notes.
--   4. Product photos must be WebP, JPEG or PNG. SVG is a document that can
--      carry script, not a photo.
--   5. No database function can be called by a visitor who is not signed in,
--      and the two internal helpers that took a shop or product id from the
--      caller cannot be called by clients at all.
-- =====================================================================


-- ---------------------------------------------------------------------
-- 1. Deactivation instead of deletion
-- ---------------------------------------------------------------------
alter table public.users
  add column if not exists is_active      boolean not null default true,
  add column if not exists deactivated_at timestamptz,
  add column if not exists deactivated_by uuid references public.users (id) on delete restrict;

-- The one place every policy and every RPC asks "which shop is this?".
-- A deactivated user belongs to none, so they see nothing and write nothing.
create or replace function public.current_shop_id()
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select u.shop_id from public.users u where u.id = auth.uid() and u.is_active;
$$;

create or replace function public.current_user_role()
returns public.user_role
language sql
stable
security definer
set search_path = public
as $$
  select u.role from public.users u where u.id = auth.uid() and u.is_active;
$$;

-- Invoker, but pin the search path anyway: it is called from policies.
create or replace function public.is_owner()
returns boolean
language sql
stable
set search_path = public
as $$
  select coalesce(public.current_user_role() = 'owner', false);
$$;

create or replace function public.remove_attendant(p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_shop_id uuid := public.current_shop_id();
  v_role    public.user_role;
begin
  if public.is_owner() is distinct from true then
    raise exception 'only an owner can remove staff';
  end if;

  select role into v_role
    from public.users
   where id = p_user_id
     and shop_id = v_shop_id;

  if not found then
    raise exception 'user not found in this shop';
  end if;

  if v_role = 'owner' or p_user_id = auth.uid() then
    raise exception 'cannot remove the shop owner';
  end if;

  update public.users
     set is_active      = false,
         deactivated_at = now(),
         deactivated_by = auth.uid()
   where id = p_user_id
     and shop_id = v_shop_id
     and is_active;
end;
$$;

-- Roster: active staff, and invites — split into those nobody has used yet
-- and those someone has signed up with but not yet confirmed (0019).
create or replace function public.get_shop_staff()
returns table (
  user_id    uuid,
  email      text,
  full_name  text,
  role       text,
  created_at timestamptz,
  status     text
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_shop_id uuid := public.current_shop_id();
begin
  if public.is_owner() is distinct from true then
    raise exception 'only an owner can view staff';
  end if;

  return query
    select
      u.id as user_id,
      coalesce(u.email, '') as email,
      u.full_name,
      u.role::text,
      u.created_at,
      'active'::text as status
    from public.users u
    where u.shop_id = v_shop_id
      and u.is_active
    union all
    select
      null::uuid as user_id,
      pi.email,
      pi.full_name,
      pi.role::text,
      pi.created_at,
      case
        when exists (select 1 from auth.users au where lower(au.email) = pi.email)
          then 'awaiting_confirmation'
        else 'invited'
      end::text as status
    from public.pending_invites pi
    where pi.shop_id = v_shop_id
    order by role desc, created_at asc;
end;
$$;


-- ---------------------------------------------------------------------
-- 2. Invites cannot be taken over by another shop; re-adding reinstates
-- ---------------------------------------------------------------------
-- The return type changes (void -> text), which CREATE OR REPLACE cannot do.
drop function if exists public.create_attendant(text, text);

create function public.create_attendant(p_email text, p_full_name text default null)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_shop_id uuid := public.current_shop_id();
  v_email   text := lower(btrim(coalesce(p_email, '')));
  v_user    public.users%rowtype;
  v_invite  public.pending_invites%rowtype;
begin
  if v_shop_id is null then
    raise exception 'no shop for current user';
  end if;

  if public.is_owner() is distinct from true then
    raise exception 'only an owner can add staff';
  end if;

  if v_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
    raise exception 'enter a valid email address';
  end if;

  select u.* into v_user
    from public.users u
   where u.email = v_email
      or u.id in (select au.id from auth.users au where lower(au.email) = v_email)
   limit 1;

  if found then
    if v_user.shop_id <> v_shop_id then
      raise exception 'this email already belongs to another shop';
    end if;
    if v_user.is_active then
      raise exception 'this person is already on your staff';
    end if;
    update public.users
       set is_active      = true,
           deactivated_at = null,
           deactivated_by = null,
           full_name      = coalesce(nullif(btrim(p_full_name), ''), full_name)
     where id = v_user.id;
    return 'reinstated';
  end if;

  select * into v_invite from public.pending_invites where email = v_email;
  if found and v_invite.shop_id <> v_shop_id then
    raise exception 'this email has already been invited by another shop';
  end if;

  insert into public.pending_invites (email, shop_id, role, full_name)
  values (v_email, v_shop_id, 'attendant', nullif(btrim(p_full_name), ''))
  on conflict (email) do update
    set full_name = excluded.full_name
    where public.pending_invites.shop_id = excluded.shop_id;

  return 'invited';
end;
$$;


-- ---------------------------------------------------------------------
-- 3. Every sale checked when it is saved
-- ---------------------------------------------------------------------
create table if not exists public.sale_flags (
  id           uuid primary key default gen_random_uuid(),
  shop_id      uuid not null references public.shops (id) on delete restrict,
  sale_id      uuid not null references public.sales (id) on delete cascade,
  sale_item_id uuid references public.sale_items (id) on delete cascade,
  kind         text not null check (kind in (
                 'below_list_price',      -- charged less than the product's price
                 'line_total_mismatch',   -- a line is not price x quantity
                 'total_mismatch'         -- the total is not the sum of its lines
               )),
  expected     numeric(12,2),
  actual       numeric(12,2),
  created_at   timestamptz not null default now(),
  reviewed_at  timestamptz,
  reviewed_by  uuid references public.users (id) on delete restrict
);
create unique index if not exists sale_flags_once
  on public.sale_flags (sale_id, coalesce(sale_item_id, '00000000-0000-0000-0000-000000000000'::uuid), kind);
create index if not exists sale_flags_open_idx
  on public.sale_flags (shop_id, created_at) where reviewed_at is null;

alter table public.sale_flags enable row level security;

-- Owner only. Written by the check below, never by a client.
drop policy if exists sale_flags_select on public.sale_flags;
create policy sale_flags_select on public.sale_flags
  for select to authenticated
  using (shop_id = public.current_shop_id() and public.is_owner());

grant select on public.sale_flags to authenticated;

-- Runs at COMMIT (a deferred constraint trigger), so it sees the sale's lines,
-- which sync_sale inserts after the sale itself. It covers a sale however it
-- arrived — through sync_sale or written to the table directly.
--
-- It must never cost a sale: if the check itself fails for any reason, the
-- sale is kept and a warning is logged. A missing note is recoverable; a
-- refused sale is money with no record.
create or replace function public.check_sale()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_sum  numeric;
  v_list numeric;
  r      record;
begin
  begin
    select coalesce(sum(i.line_total), 0) into v_sum
      from public.sale_items i
     where i.sale_id = new.id;

    if v_sum <> new.total then
      insert into public.sale_flags (shop_id, sale_id, kind, expected, actual)
      values (new.shop_id, new.id, 'total_mismatch', v_sum, new.total)
      on conflict do nothing;
    end if;

    for r in
      select i.* from public.sale_items i where i.sale_id = new.id
    loop
      -- The till rounds each line to the cent in floating point; a cent of
      -- slack absorbs a half-cent rounded the other way, and nothing more.
      if abs(round(r.unit_price * r.quantity, 2) - r.line_total) > 0.01 then
        insert into public.sale_flags (shop_id, sale_id, sale_item_id, kind, expected, actual)
        values (new.shop_id, new.id, r.id, 'line_total_mismatch',
                round(r.unit_price * r.quantity, 2), r.line_total)
        on conflict do nothing;
      end if;

      -- The till never lets a price be typed, so a line below list means the
      -- price changed while the phone was offline — or someone sent this sale
      -- by other means. Either way the owner should know.
      v_list := null;
      if r.portion_name is not null then
        select pp.price into v_list
          from public.product_portions pp
         where pp.product_id = r.product_id
           and pp.shop_id = new.shop_id
           and lower(btrim(pp.name)) = lower(btrim(r.portion_name))
         limit 1;
      else
        select p.selling_price into v_list
          from public.products p
         where p.id = r.product_id
           and p.shop_id = new.shop_id;
      end if;

      if v_list is not null and r.unit_price < v_list then
        insert into public.sale_flags (shop_id, sale_id, sale_item_id, kind, expected, actual)
        values (new.shop_id, new.id, r.id, 'below_list_price', v_list, r.unit_price)
        on conflict do nothing;
      end if;
    end loop;
  exception when others then
    raise warning 'check_sale(%) skipped: %', new.id, sqlerrm;
  end;
  return null;
end;
$$;

drop trigger if exists sales_check on public.sales;
create constraint trigger sales_check
  after insert on public.sales
  deferrable initially deferred
  for each row execute function public.check_sale();

-- The owner marks a sale's notes as looked at. Nothing is deleted.
create or replace function public.review_sale_flags(p_sale_id uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count integer;
begin
  if public.is_owner() is distinct from true then
    raise exception 'only an owner can review flagged sales';
  end if;

  update public.sale_flags
     set reviewed_at = now(),
         reviewed_by = auth.uid()
   where sale_id = p_sale_id
     and shop_id = public.current_shop_id()
     and reviewed_at is null;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;


-- ---------------------------------------------------------------------
-- 4. Photos are photos
-- ---------------------------------------------------------------------
-- NOT VALID: applies to every new or changed photo without re-reading the
-- ones already stored.
alter table public.product_images drop constraint if exists product_images_data_type;
alter table public.product_images
  add constraint product_images_data_type
  check (data ~ '^data:image/(webp|jpeg|png);base64,') not valid;


-- ---------------------------------------------------------------------
-- 5. Who may call what
-- ---------------------------------------------------------------------
-- 0015's auto_confirm_user (created only on a real Supabase database) is
-- SECURITY DEFINER with no fixed search path. Pin it.
do $$
begin
  if exists (select 1 from pg_proc
              where proname = 'auto_confirm_user'
                and pronamespace = 'public'::regnamespace) then
    execute 'alter function public.auto_confirm_user() set search_path = public';
  end if;
end $$;

-- Postgres lets EVERYONE (the PUBLIC pseudo-role) execute a new function, and
-- Supabase adds the `anon` role on top. Nothing in this app is meant to be
-- called before signing in, so both go. Signed-in users keep exactly what
-- they had, except the internal helpers below. Trigger functions are not
-- callable directly anyway; they lose the grant for tidiness.
--
-- Re-run this block at the end of any future migration that adds a function
-- (test/security.test.mjs fails until you do).
do $$
declare
  f record;
  internal text[] := array[
    -- took a shop id from the caller: any user could add rows to any shop
    'seed_default_units',
    -- maintenance only; the stock trigger keeps quantities right
    'recompute_product_quantity',
    -- 0019: puts a user into an invited shop. Callable by a client, it would
    -- let anyone join any shop that had invited them — or anyone else.
    'join_invited_shop',
    -- 0020: writes an activity-log line as whoever is signed in. A client
    -- holding it could forge the log.
    'write_activity',
    -- 0023: platform admin internals
    'admin_audit', 'require_platform_admin'
  ];
begin
  for f in
    select p.oid::regprocedure as sig, p.proname, t.typname = 'trigger' as is_trigger
      from pg_proc p
      join pg_type t on t.oid = p.prorettype
     where p.pronamespace = 'public'::regnamespace
       and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
  loop
    execute format('revoke execute on function %s from public, anon', f.sig);
    if f.is_trigger or f.proname = any (internal) then
      execute format('revoke execute on function %s from authenticated', f.sig);
    else
      execute format('grant execute on function %s to authenticated', f.sig);
    end if;
  end loop;
end $$;

-- Functions created from now on in `public` are not given to `anon`.
alter default privileges in schema public revoke execute on functions from anon;
