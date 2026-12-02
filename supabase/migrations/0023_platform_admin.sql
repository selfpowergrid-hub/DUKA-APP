-- =====================================================================
-- 0023_platform_admin.sql — the provider's admin: every client, pausing,
-- and the groundwork for paid plans
-- =====================================================================
-- Safe to re-run. Paste into the Supabase SQL editor and run once, after 0022.
-- Then make yourself an admin (see "Make yourself an admin" at the bottom).
--
-- Until now the database only knew SHOPS and the people in them; nobody could
-- see across shops, by design. The provider of Duka Lite needs to: to see who
-- the clients are, to help them, and to pause a shop that has not paid. This
-- adds that, without weakening the walls between shops:
--
--   * platform_admins — the provider's own people. Not a shop role. A shop
--     owner can never become one through the app.
--   * Every cross-shop read and every admin action is a SECURITY DEFINER
--     function that first checks is_platform_admin(). No table is opened.
--   * shops.status 'paused': everyone in that shop is refused by the server,
--     with a clear message, on every read and write. Nothing is deleted; the
--     shop's phones keep their unsent work and send it when it is resumed.
--   * plans / subscriptions / subscription_payments: the groundwork for paid
--     plans. Every shop starts on 'free'. Payments are recorded by hand for
--     now; M-Pesa can fill the same table later.
--   * platform_audit — every admin action, append-only.
--
-- Passwords are never readable — Supabase stores them as a one-way hash, and
-- so does this. An admin can SET a temporary password (admin_set_password),
-- which is logged; nobody can see one.
-- =====================================================================


-- ---------------------------------------------------------------------
-- 1. Who the provider's admins are
-- ---------------------------------------------------------------------
create table if not exists public.platform_admins (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  note       text,
  created_at timestamptz not null default now()
);
alter table public.platform_admins enable row level security;
-- No policy: reading it returns nothing to anyone. Only is_platform_admin()
-- (SECURITY DEFINER) looks inside.
revoke all on public.platform_admins from anon, authenticated;
grant select on public.platform_admins to authenticated;

create or replace function public.is_platform_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from public.platform_admins where user_id = auth.uid());
$$;


-- ---------------------------------------------------------------------
-- 2. Pausing a shop
-- ---------------------------------------------------------------------
alter table public.shops
  add column if not exists status        text not null default 'active',
  add column if not exists paused_at     timestamptz,
  add column if not exists paused_reason text,
  add column if not exists paused_by     uuid;
alter table public.shops drop constraint if exists shops_status_check;
alter table public.shops add constraint shops_status_check check (status in ('active', 'paused'));

-- An owner may rename the shop and set its reminder wording — nothing else.
-- (Supabase's default grants would otherwise let an owner un-pause their own
-- shop with one request: the same hole 0021 closed on users.)
revoke update on public.shops from anon, authenticated;
grant update (name, reminder_template) on public.shops to authenticated;

create or replace function public.guard_shop_row()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if current_user in ('authenticated', 'anon') and (
       new.id            is distinct from old.id
    or new.status        is distinct from old.status
    or new.paused_at     is distinct from old.paused_at
    or new.paused_reason is distinct from old.paused_reason
    or new.paused_by     is distinct from old.paused_by
    or new.created_at    is distinct from old.created_at
  ) then
    raise exception 'only the provider of Duka Lite can pause or resume a shop';
  end if;
  return new;
end;
$$;
drop trigger if exists shops_guard on public.shops;
create trigger shops_guard
  before update on public.shops
  for each row execute function public.guard_shop_row();

-- The one place every policy and RPC asks "which shop?". For a paused shop it
-- does not answer "none" — an empty answer reads to a phone as "this shop has
-- no products", and would wipe its copy of some of them. It RAISES, so every
-- request fails loudly with a message the app recognises and shows.
create or replace function public.current_shop_id()
returns uuid
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_shop   uuid;
  v_status text;
begin
  select u.shop_id, s.status into v_shop, v_status
    from public.users u
    join public.shops s on s.id = u.shop_id
   where u.id = auth.uid()
     and u.is_active;
  if v_status = 'paused' then
    raise exception 'This shop''s account is paused. Contact the provider of Duka Lite to restore it.'
      using hint = 'shop_paused';
  end if;
  return v_shop;
end;
$$;


-- ---------------------------------------------------------------------
-- 3. Plans and subscriptions (groundwork; prices come later)
-- ---------------------------------------------------------------------
create table if not exists public.plans (
  code           text primary key check (code ~ '^[a-z0-9_]{2,30}$'),
  name           text not null check (length(btrim(name)) between 1 and 60),
  price_kes      numeric(12,2) not null default 0 check (price_kes >= 0),
  billing_period text not null default 'monthly'
                   check (billing_period in ('free', 'monthly', 'quarterly', 'yearly')),
  trial_days     integer not null default 0 check (trial_days >= 0),
  -- NULL means no limit.
  max_staff      integer check (max_staff is null or max_staff >= 0),
  max_products   integer check (max_products is null or max_products >= 0),
  features       jsonb not null default '{}'::jsonb,
  is_active      boolean not null default true,
  sort_order     integer not null default 100,
  created_at     timestamptz not null default now()
);
alter table public.plans enable row level security;
-- The price list is public to anyone signed in (a future "choose a plan"
-- screen reads it); only admins change it, through functions.
drop policy if exists plans_select on public.plans;
create policy plans_select on public.plans for select to authenticated using (true);
revoke all on public.plans from anon, authenticated;
grant select on public.plans to authenticated;

insert into public.plans (code, name, price_kes, billing_period, sort_order)
values ('free', 'Free (before plans launch)', 0, 'free', 0)
on conflict (code) do nothing;

create table if not exists public.subscriptions (
  shop_id            uuid primary key references public.shops (id) on delete restrict,
  plan_code          text not null references public.plans (code),
  status             text not null default 'active'
                       check (status in ('trialing', 'active', 'past_due', 'cancelled')),
  started_at         timestamptz not null default now(),
  trial_ends_at      timestamptz,
  current_period_end date,
  notes              text,
  updated_at         timestamptz not null default now(),
  updated_by         uuid
);
alter table public.subscriptions enable row level security;
-- An owner can see their own plan (for a future "My plan" screen). Nobody
-- writes it except through the admin functions.
drop policy if exists subscriptions_select on public.subscriptions;
create policy subscriptions_select on public.subscriptions
  for select to authenticated
  using (shop_id = public.current_shop_id() and public.is_owner());
revoke all on public.subscriptions from anon, authenticated;
grant select on public.subscriptions to authenticated;

-- Every existing shop starts on the free plan…
insert into public.subscriptions (shop_id, plan_code, status)
select s.id, 'free', 'active' from public.shops s
on conflict (shop_id) do nothing;

-- …and so does every new one.
create or replace function public.subscribe_new_shop()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.subscriptions (shop_id, plan_code, status)
  values (new.id, 'free', 'active')
  on conflict (shop_id) do nothing;
  return null;
end;
$$;
drop trigger if exists shops_subscribe on public.shops;
create trigger shops_subscribe
  after insert on public.shops
  for each row execute function public.subscribe_new_shop();

create table if not exists public.subscription_payments (
  id           uuid primary key default gen_random_uuid(),
  shop_id      uuid not null references public.shops (id) on delete restrict,
  amount       numeric(12,2) not null check (amount > 0),
  method       text not null check (method in ('mpesa', 'cash', 'bank', 'other')),
  reference    text check (reference is null or length(reference) <= 60),
  paid_on      date not null,
  covers_until date,
  note         text check (note is null or length(note) <= 300),
  recorded_by  uuid,
  created_at   timestamptz not null default now()
);
create index if not exists subscription_payments_shop_idx
  on public.subscription_payments (shop_id, paid_on desc);
alter table public.subscription_payments enable row level security;
drop policy if exists subscription_payments_select on public.subscription_payments;
create policy subscription_payments_select on public.subscription_payments
  for select to authenticated
  using (shop_id = public.current_shop_id() and public.is_owner());
revoke all on public.subscription_payments from anon, authenticated;
grant select on public.subscription_payments to authenticated;


-- ---------------------------------------------------------------------
-- 4. The provider's settings, and its audit trail
-- ---------------------------------------------------------------------
-- What a paused shop is told: who to call. Edited in Admin.
create table if not exists public.platform_settings (
  key   text primary key check (key in ('provider_name', 'support_phone', 'support_email')),
  value text check (value is null or length(value) <= 120)
);
alter table public.platform_settings enable row level security;
revoke all on public.platform_settings from anon, authenticated;
grant select on public.platform_settings to authenticated;  -- no policy: returns nothing

create table if not exists public.platform_audit (
  id       uuid primary key default gen_random_uuid(),
  actor_id uuid,
  action   text not null,
  shop_id  uuid,
  user_id  uuid,
  detail   jsonb not null default '{}'::jsonb,
  at       timestamptz not null default now()
);
create index if not exists platform_audit_shop_idx on public.platform_audit (shop_id, at desc);
alter table public.platform_audit enable row level security;
revoke all on public.platform_audit from anon, authenticated;
grant select on public.platform_audit to authenticated;  -- no policy: returns nothing

create or replace function public.platform_audit_is_append_only()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  raise exception 'the admin audit trail cannot be changed or deleted';
end;
$$;
drop trigger if exists platform_audit_no_change on public.platform_audit;
create trigger platform_audit_no_change
  before update or delete on public.platform_audit
  for each row execute function public.platform_audit_is_append_only();
drop trigger if exists platform_audit_no_truncate on public.platform_audit;
create trigger platform_audit_no_truncate
  before truncate on public.platform_audit
  for each statement execute function public.platform_audit_is_append_only();


-- ---------------------------------------------------------------------
-- 5. What any signed-in person may ask about their own account
-- ---------------------------------------------------------------------
-- Deliberately does NOT call current_shop_id(), so a paused shop can still
-- learn THAT it is paused, why, and who to call.
create or replace function public.my_account_status()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'shop_status',   s.status,
    'paused_reason', s.paused_reason,
    'paused_at',     s.paused_at,
    'plan_code',     sub.plan_code,
    'plan_name',     p.name,
    'sub_status',    sub.status,
    'period_end',    sub.current_period_end,
    'is_admin',      public.is_platform_admin(),
    'provider_name', (select value from public.platform_settings where key = 'provider_name'),
    'support_phone', (select value from public.platform_settings where key = 'support_phone'),
    'support_email', (select value from public.platform_settings where key = 'support_email')
  )
  from public.users u
  join public.shops s on s.id = u.shop_id
  left join public.subscriptions sub on sub.shop_id = s.id
  left join public.plans p on p.code = sub.plan_code
  where u.id = auth.uid();
$$;


-- ---------------------------------------------------------------------
-- 6. The admin's functions — every one checks is_platform_admin() first
-- ---------------------------------------------------------------------
create or replace function public.require_platform_admin()
returns void
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not public.is_platform_admin() then
    raise exception 'only the provider''s admins can do this';
  end if;
end;
$$;

create or replace function public.admin_audit(p_action text, p_shop uuid, p_user uuid, p_detail jsonb)
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.platform_audit (actor_id, action, shop_id, user_id, detail)
  values (auth.uid(), p_action, p_shop, p_user, coalesce(p_detail, '{}'::jsonb));
$$;

-- Everyone, one row per person, with their shop and its plan.
create or replace function public.admin_list_users()
returns table (
  user_id         uuid,
  full_name       text,
  email           text,
  phone           text,
  role            text,
  user_active     boolean,
  joined_at       timestamptz,
  last_sign_in_at timestamptz,
  email_confirmed boolean,
  shop_id         uuid,
  shop_name       text,
  shop_status     text,
  plan_code       text,
  sub_status      text,
  period_end      date
)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  perform public.require_platform_admin();
  return query
    select u.id, u.full_name, coalesce(u.email, au.email)::text, u.phone, u.role::text,
           u.is_active, u.created_at, (to_jsonb(au) ->> 'last_sign_in_at')::timestamptz,
           (to_jsonb(au) ->> 'email_confirmed_at') is not null,
           s.id, s.name, s.status, sub.plan_code, sub.status, sub.current_period_end
      from public.users u
      join public.shops s on s.id = u.shop_id
      left join auth.users au on au.id = u.id
      left join public.subscriptions sub on sub.shop_id = s.id
     order by s.name, (u.role = 'owner') desc, u.created_at;
end;
$$;

-- One client (shop) in full.
create or replace function public.admin_shop_detail(p_shop uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v jsonb;
begin
  perform public.require_platform_admin();
  if not exists (select 1 from public.shops where id = p_shop) then
    raise exception 'no such shop';
  end if;

  select jsonb_build_object(
    'shop', (select to_jsonb(s) - 'reminder_template' from public.shops s where s.id = p_shop),
    'subscription', (select to_jsonb(sub) from public.subscriptions sub where sub.shop_id = p_shop),
    'people', coalesce((
      select jsonb_agg(jsonb_build_object(
        'user_id', u.id, 'full_name', u.full_name, 'email', coalesce(u.email, au.email),
        'phone', u.phone, 'role', u.role, 'is_active', u.is_active, 'joined_at', u.created_at,
        'last_sign_in_at', to_jsonb(au) ->> 'last_sign_in_at',
        'email_confirmed', (to_jsonb(au) ->> 'email_confirmed_at') is not null
      ) order by (u.role = 'owner') desc, u.created_at)
      from public.users u left join auth.users au on au.id = u.id
      where u.shop_id = p_shop), '[]'::jsonb),
    'usage', jsonb_build_object(
      'products',       (select count(*) from public.products where shop_id = p_shop and is_active),
      'customers',      (select count(*) from public.customers where shop_id = p_shop),
      'sales_30d',      (select count(*) from public.sales
                          where shop_id = p_shop and business_date >= current_date - 30),
      'takings_30d',    (select coalesce(sum(total), 0) from public.sales
                          where shop_id = p_shop and business_date >= current_date - 30),
      'sales_all',      (select count(*) from public.sales where shop_id = p_shop),
      'last_sale_at',   (select max(created_at) from public.sales where shop_id = p_shop)
    ),
    'payments', coalesce((
      select jsonb_agg(to_jsonb(p) order by p.paid_on desc, p.created_at desc)
      from public.subscription_payments p where p.shop_id = p_shop), '[]'::jsonb),
    'history', coalesce((
      select jsonb_agg(jsonb_build_object('action', a.action, 'at', a.at, 'detail', a.detail,
                                          'actor', (select coalesce(x.full_name, x.email) from public.users x where x.id = a.actor_id))
                       order by a.at desc)
      from (select * from public.platform_audit where shop_id = p_shop order by at desc limit 30) a),
      '[]'::jsonb)
  ) into v;
  return v;
end;
$$;

create or replace function public.admin_set_shop_status(p_shop uuid, p_status text, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.require_platform_admin();
  if p_status not in ('active', 'paused') then
    raise exception 'status must be active or paused';
  end if;
  if p_status = 'paused' and coalesce(btrim(p_reason), '') = '' then
    raise exception 'give a reason for pausing — the shop is shown it';
  end if;

  update public.shops
     set status        = p_status,
         paused_at     = case when p_status = 'paused' then now() end,
         paused_reason = case when p_status = 'paused' then left(btrim(p_reason), 200) end,
         paused_by     = case when p_status = 'paused' then auth.uid() end
   where id = p_shop;
  if not found then
    raise exception 'no such shop';
  end if;

  perform public.admin_audit(
    case when p_status = 'paused' then 'shop_paused' else 'shop_resumed' end,
    p_shop, null, jsonb_build_object('reason', nullif(btrim(coalesce(p_reason, '')), '')));
end;
$$;

create or replace function public.admin_set_subscription(
  p_shop       uuid,
  p_plan       text,
  p_status     text,
  p_period_end date,
  p_notes      text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.require_platform_admin();
  if not exists (select 1 from public.plans where code = p_plan) then
    raise exception 'no such plan';
  end if;

  insert into public.subscriptions (shop_id, plan_code, status, current_period_end, notes, updated_at, updated_by)
  values (p_shop, p_plan, p_status, p_period_end, nullif(btrim(coalesce(p_notes, '')), ''), now(), auth.uid())
  on conflict (shop_id) do update
    set plan_code          = excluded.plan_code,
        status             = excluded.status,
        current_period_end = excluded.current_period_end,
        notes              = excluded.notes,
        updated_at         = now(),
        updated_by         = auth.uid();

  perform public.admin_audit('subscription_changed', p_shop, null, jsonb_build_object(
    'plan', p_plan, 'status', p_status, 'period_end', p_period_end));
end;
$$;

create or replace function public.admin_record_payment(
  p_shop         uuid,
  p_amount       numeric,
  p_method       text,
  p_reference    text,
  p_paid_on      date,
  p_covers_until date,
  p_note         text
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
begin
  perform public.require_platform_admin();
  insert into public.subscription_payments (shop_id, amount, method, reference, paid_on, covers_until, note, recorded_by)
  values (p_shop, p_amount, p_method, nullif(upper(btrim(coalesce(p_reference, ''))), ''),
          coalesce(p_paid_on, current_date), p_covers_until,
          nullif(btrim(coalesce(p_note, '')), ''), auth.uid())
  returning id into v_id;

  -- A payment that says what it covers moves the paid-up date on.
  if p_covers_until is not null then
    update public.subscriptions
       set current_period_end = greatest(coalesce(current_period_end, p_covers_until), p_covers_until),
           status = case when status in ('past_due', 'trialing') then 'active' else status end,
           updated_at = now(), updated_by = auth.uid()
     where shop_id = p_shop;
  end if;

  perform public.admin_audit('payment_recorded', p_shop, null, jsonb_build_object(
    'amount', p_amount, 'method', p_method, 'reference', p_reference, 'covers_until', p_covers_until));
  return v_id;
end;
$$;

-- Sign-in on or off for one person (an owner included — for a client that
-- has left, while their shop's records stay).
create or replace function public.admin_set_user_active(p_user uuid, p_active boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_shop uuid;
begin
  perform public.require_platform_admin();
  update public.users
     set is_active      = p_active,
         deactivated_at = case when p_active then null else now() end,
         deactivated_by = case when p_active then null else auth.uid() end
   where id = p_user
  returning shop_id into v_shop;
  if not found then
    raise exception 'no such person';
  end if;
  perform public.admin_audit(case when p_active then 'user_enabled' else 'user_disabled' end,
                             v_shop, p_user, '{}'::jsonb);
end;
$$;

-- A temporary password, for a client who is locked out. Stored the way
-- Supabase stores every password — a one-way bcrypt hash — so it cannot be
-- read back by anyone. The audit records THAT it was set, never what to.
create or replace function public.admin_set_password(p_user uuid, p_password text)
returns void
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_shop uuid;
begin
  perform public.require_platform_admin();
  if length(coalesce(p_password, '')) < 8 then
    raise exception 'a password needs at least 8 characters';
  end if;
  select shop_id into v_shop from public.users where id = p_user;
  if not found then
    raise exception 'no such person';
  end if;

  update auth.users
     set encrypted_password = crypt(p_password, gen_salt('bf')),
         updated_at         = now()
   where id = p_user;

  perform public.admin_audit('password_set', v_shop, p_user, '{}'::jsonb);
end;
$$;

create or replace function public.admin_list_plans()
returns setof public.plans
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  perform public.require_platform_admin();
  return query select * from public.plans order by sort_order, price_kes, code;
end;
$$;

create or replace function public.admin_get_settings()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  perform public.require_platform_admin();
  return coalesce((select jsonb_object_agg(key, value) from public.platform_settings), '{}'::jsonb);
end;
$$;

create or replace function public.admin_set_setting(p_key text, p_value text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.require_platform_admin();
  insert into public.platform_settings (key, value)
  values (p_key, nullif(btrim(coalesce(p_value, '')), ''))
  on conflict (key) do update set value = excluded.value;
  perform public.admin_audit('setting_changed', null, null, jsonb_build_object('key', p_key, 'value', p_value));
end;
$$;


-- ---------------------------------------------------------------------
-- 7. Who may call what (0018's block — every migration that adds a function)
-- ---------------------------------------------------------------------
do $$
declare
  f record;
  internal text[] := array[
    'seed_default_units', 'recompute_product_quantity', 'join_invited_shop', 'write_activity',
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


-- =====================================================================
-- Make yourself an admin — run ONCE, separately, with YOUR sign-in email:
--
--   insert into public.platform_admins (user_id, note)
--   select id, 'owner of the platform' from auth.users
--    where email = 'you@example.com'
--   on conflict do nothing;
--
-- Kept out of this file on purpose, so no one's email lives in the code.
-- =====================================================================
