-- =====================================================================
-- 0027_plans_billing.sql — the provider's prices, trials and payments
-- =====================================================================
-- Safe to re-run. Paste into the Supabase SQL editor and run once, after 0026.
--
-- How Duka Lite is sold (the provider's model):
--
--   * ONE price list for everyone, every amount set by the provider:
--       - a monthly price; the client pays for 1, 3, 6 or 12 months at a
--         time, and 6 or 12 months come with free months — 6 months for
--         the price of 5, 12 for the price of 10 to begin with (both are
--         settings);
--       - or OUTRIGHT: a one-off price that includes the first year, then a
--         yearly maintenance fee.
--   * A new shop gets a free trial (14 days to begin with) — once the
--     provider switches billing on. Until then nothing changes for anyone.
--   * The provider can make any shop free (complimentary): never billed,
--     never paused. Every shop that exists today stays free.
--   * A grace period (14 days) after a paid period or maintenance year runs
--     out. It is SAVED here; the automatic pause that uses it comes with the
--     client-facing step, so nobody is paused before they can see why.
--
-- Plans (0023's table) become the three ways a shop can stand:
--   free (complimentary) · subscription · outright.
-- The prices live in billing_settings (one row), not on the plans.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. The price list — one row, provider only
-- ---------------------------------------------------------------------
create table if not exists public.billing_settings (
  id                 boolean primary key default true check (id),
  billing_on         boolean not null default false,
  price_monthly      numeric(12,2) check (price_monthly is null or price_monthly > 0),
  free_months_6      integer not null default 1 check (free_months_6 between 0 and 5),
  free_months_12     integer not null default 2 check (free_months_12 between 0 and 11),
  price_outright     numeric(12,2) check (price_outright is null or price_outright > 0),
  maintenance_yearly numeric(12,2) check (maintenance_yearly is null or maintenance_yearly > 0),
  trial_days         integer not null default 14 check (trial_days between 0 and 365),
  grace_days         integer not null default 14 check (grace_days between 0 and 90),
  updated_at         timestamptz not null default now(),
  updated_by         uuid
);
insert into public.billing_settings (id) values (true) on conflict (id) do nothing;
alter table public.billing_settings enable row level security;
revoke all on public.billing_settings from anon, authenticated;

-- The three ways a shop stands. The first plan stays "free" (0023's) and is
-- renamed for what it now means.
update public.plans set name = 'Free (complimentary)' where code = 'free' and name = 'Free (before plans launch)';
insert into public.plans (code, name, price_kes, billing_period, sort_order)
values ('subscription', 'Subscription', 0, 'monthly', 10),
       ('outright',     'Outright',     0, 'yearly',  20)
on conflict (code) do nothing;

-- What each payment was for, so the history reads "6 months (1 free)".
alter table public.subscription_payments add column if not exists kind text
  check (kind is null or kind in ('months', 'outright', 'maintenance', 'other'));
alter table public.subscription_payments add column if not exists months integer
  check (months is null or months in (1, 3, 6, 12));
alter table public.subscription_payments add column if not exists free_months integer
  check (free_months is null or free_months between 0 and 11);

-- Nairobi's date: billing days are Kenyan days, not UTC ones.
create or replace function public.nairobi_today()
returns date
language sql
stable
set search_path = public
as $$
  select (now() at time zone 'Africa/Nairobi')::date;
$$;

-- ---------------------------------------------------------------------
-- 2. The provider reads and sets the price list
-- ---------------------------------------------------------------------
create or replace function public.admin_get_pricing()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  perform public.require_platform_admin();
  return (select to_jsonb(b) - 'id' from public.billing_settings b where b.id);
end;
$$;

create or replace function public.admin_save_pricing(
  p_billing_on         boolean,
  p_price_monthly      numeric,
  p_free_months_6      integer,
  p_free_months_12     integer,
  p_price_outright     numeric,
  p_maintenance_yearly numeric,
  p_trial_days         integer,
  p_grace_days         integer
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.require_platform_admin();
  if p_billing_on and coalesce(p_price_monthly, 0) <= 0 then
    raise exception 'set the monthly price before switching billing on';
  end if;
  if (p_price_outright is null) <> (p_maintenance_yearly is null) then
    raise exception 'outright needs both its price and the yearly maintenance fee (or neither)';
  end if;

  update public.billing_settings
     set billing_on         = coalesce(p_billing_on, false),
         price_monthly      = p_price_monthly,
         free_months_6      = coalesce(p_free_months_6, 1),
         free_months_12     = coalesce(p_free_months_12, 2),
         price_outright     = p_price_outright,
         maintenance_yearly = p_maintenance_yearly,
         trial_days         = coalesce(p_trial_days, 14),
         grace_days         = coalesce(p_grace_days, 14),
         updated_at         = now(),
         updated_by         = auth.uid()
   where id;
  -- Keep the plans' own price column telling the truth, for any list that shows it.
  update public.plans set price_kes = coalesce(p_price_monthly, 0) where code = 'subscription';
  update public.plans set price_kes = coalesce(p_maintenance_yearly, 0) where code = 'outright';

  perform public.admin_audit('pricing_changed', null, null, jsonb_build_object(
    'billing_on', p_billing_on, 'monthly', p_price_monthly, 'free_6', p_free_months_6,
    'free_12', p_free_months_12, 'outright', p_price_outright, 'maintenance', p_maintenance_yearly,
    'trial_days', p_trial_days, 'grace_days', p_grace_days));
end;
$$;

-- ---------------------------------------------------------------------
-- 3. A new shop: a free trial, once billing is on
-- ---------------------------------------------------------------------
create or replace function public.subscribe_new_shop()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  b public.billing_settings%rowtype;
begin
  select * into b from public.billing_settings where id;
  if found and b.billing_on then
    insert into public.subscriptions (shop_id, plan_code, status, trial_ends_at, current_period_end, notes)
    values (new.id, 'subscription',
            case when b.trial_days > 0 then 'trialing' else 'active' end,
            case when b.trial_days > 0 then now() + make_interval(days => b.trial_days) end,
            public.nairobi_today() + b.trial_days,
            case when b.trial_days > 0 then b.trial_days || '-day free trial' end)
    on conflict (shop_id) do nothing;
  else
    insert into public.subscriptions (shop_id, plan_code, status)
    values (new.id, 'free', 'active')
    on conflict (shop_id) do nothing;
  end if;
  return null;
end;
$$;

-- ---------------------------------------------------------------------
-- 4. Taking a payment: the database works out what it buys
-- ---------------------------------------------------------------------
-- p_kind:   'months' (with p_months 1, 3, 6 or 12), 'outright', 'maintenance'.
-- p_amount: what was actually paid — the list price unless the provider
--           agreed another; it does not change what the payment buys.
-- Time runs on from the later of the paid-up date and the day paid: paying
-- early loses no days, paying late does not backdate.
create or replace function public.admin_take_payment(
  p_shop      uuid,
  p_kind      text,
  p_months    integer,
  p_amount    numeric,
  p_method    text,
  p_reference text,
  p_paid_on   date,
  p_note      text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  b        public.billing_settings%rowtype;
  s        public.subscriptions%rowtype;
  v_paid   date := coalesce(p_paid_on, public.nairobi_today());
  v_base   date;
  v_free   integer := 0;
  v_until  date;
  v_plan   text;
  v_id     uuid;
begin
  perform public.require_platform_admin();
  select * into b from public.billing_settings where id;
  select * into s from public.subscriptions where shop_id = p_shop for update;
  if not found then
    raise exception 'no such shop';
  end if;
  if coalesce(p_amount, 0) <= 0 then
    raise exception 'enter the amount paid';
  end if;

  v_base := greatest(coalesce(s.current_period_end, v_paid), v_paid);

  if p_kind = 'months' then
    if p_months not in (1, 3, 6, 12) then
      raise exception 'choose 1, 3, 6 or 12 months';
    end if;
    if s.plan_code = 'outright' then
      raise exception 'this shop bought Duka Lite outright: record its yearly maintenance instead';
    end if;
    -- The free months are in the PRICE (6 months for the price of 5), not
    -- extra time: 6 months buys 6 months.
    v_free  := case p_months when 6 then b.free_months_6 when 12 then b.free_months_12 else 0 end;
    v_until := (v_base + make_interval(months => p_months))::date;
    v_plan  := 'subscription';
  elsif p_kind = 'outright' then
    -- The outright price includes the first year from the day it is paid.
    v_until := (v_paid + interval '12 months')::date;
    v_plan  := 'outright';
  elsif p_kind = 'maintenance' then
    if s.plan_code <> 'outright' then
      raise exception 'maintenance is for shops that bought Duka Lite outright';
    end if;
    v_until := (v_base + interval '12 months')::date;
    v_plan  := 'outright';
  else
    raise exception 'say what the payment is for: months, outright or maintenance';
  end if;

  insert into public.subscription_payments
    (shop_id, amount, method, reference, paid_on, covers_until, note, recorded_by, kind, months, free_months)
  values (p_shop, p_amount, p_method, nullif(upper(btrim(coalesce(p_reference, ''))), ''), v_paid, v_until,
          nullif(btrim(coalesce(p_note, '')), ''), auth.uid(), p_kind,
          case when p_kind = 'months' then p_months end,
          case when p_kind = 'months' then v_free end)
  returning id into v_id;

  update public.subscriptions
     set plan_code          = v_plan,
         status             = 'active',
         trial_ends_at      = null,
         current_period_end = v_until,
         updated_at         = now(),
         updated_by         = auth.uid()
   where shop_id = p_shop;

  perform public.admin_audit('payment_recorded', p_shop, null, jsonb_build_object(
    'amount', p_amount, 'method', p_method, 'reference', p_reference, 'kind', p_kind,
    'months', p_months, 'free_months', v_free, 'covers_until', v_until));
  return jsonb_build_object('id', v_id, 'covers_until', v_until, 'free_months', v_free, 'plan', v_plan);
end;
$$;

-- ---------------------------------------------------------------------
-- 5. The billing picture, for the admin's tiles
-- ---------------------------------------------------------------------
create or replace function public.admin_billing_summary()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_today date := public.nairobi_today();
  v_month date := date_trunc('month', v_today)::date;
begin
  perform public.require_platform_admin();
  return jsonb_build_object(
    'today',              v_today,
    'income_this_month',  (select coalesce(sum(amount), 0) from public.subscription_payments
                            where paid_on >= v_month),
    'payments_this_month',(select count(*) from public.subscription_payments where paid_on >= v_month),
    'income_last_month',  (select coalesce(sum(amount), 0) from public.subscription_payments
                            where paid_on >= (v_month - interval '1 month')::date and paid_on < v_month),
    'trialing',           (select count(*) from public.subscriptions where status = 'trialing'),
    'due_soon',           (select count(*) from public.subscriptions
                            where plan_code <> 'free' and status <> 'cancelled'
                              and current_period_end between v_today and v_today + 7),
    'overdue',            (select count(*) from public.subscriptions
                            where plan_code <> 'free' and status <> 'cancelled'
                              and current_period_end < v_today),
    'by_plan',            coalesce((select jsonb_object_agg(plan_code, n)
                                      from (select plan_code, count(*) n from public.subscriptions
                                             group by plan_code) x), '{}'::jsonb)
  );
end;
$$;


-- ---------------------------------------------------------------------
-- Who may call what (0018's block — every migration that adds a function)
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
