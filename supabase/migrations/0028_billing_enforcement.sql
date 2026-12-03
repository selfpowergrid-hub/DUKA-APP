-- =====================================================================
-- 0028_billing_enforcement.sql — clients see their plan; unpaid shops pause
-- =====================================================================
-- Safe to re-run. Paste into the Supabase SQL editor and run once, after 0027.
--
-- 0027 gave the provider a price list and a way to record payments. This
-- is the client's side of it:
--
--   * HOW TO PAY. The provider's M-Pesa Paybill and/or Till, and any other
--     instructions, are settings (Admin → Settings). Every shop has its own
--     short PAY CODE ("DL" and six characters of its id) to use as the
--     Paybill account number, so a payment can be matched to the shop.
--   * WHAT THE SHOP IS TOLD. my_account_status() — which works even while
--     the shop is paused — now also gives the paid-up date's grace, the day
--     the shop would pause, the price list, and how to pay. my_payments()
--     gives an OWNER their shop's payment history.
--   * THE AUTOMATIC PAUSE. A shop on a subscription or outright whose
--     paid-up date (or trial) ended more than the grace period ago (14 days
--     to begin with) is paused: current_shop_id() refuses it exactly as it
--     refuses a shop the provider paused by hand, with the same message.
--     Nothing is stored or scheduled — it is worked out on every request —
--     so the moment the provider records a payment, the shop is back.
--     Free (complimentary) shops and cancelled subscriptions never pause
--     this way.
--
-- Pausing never makes current_shop_id() return NULL: it RAISES. (A NULL
-- would make every pull come back empty, and an empty pull wipes a phone.)
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. How clients pay: more provider settings
-- ---------------------------------------------------------------------
do $$
declare
  c record;
begin
  for c in
    select conname from pg_constraint
     where conrelid = 'public.platform_settings'::regclass and contype = 'c'
  loop
    execute format('alter table public.platform_settings drop constraint %I', c.conname);
  end loop;
end $$;
alter table public.platform_settings add constraint platform_settings_key_check check (key in (
  'provider_name', 'support_phone', 'support_email', 'pay_paybill', 'pay_till', 'pay_note'));
alter table public.platform_settings add constraint platform_settings_value_check check (
  value is null or length(value) <= 300);

create or replace function public.admin_set_setting(p_key text, p_value text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v text := nullif(btrim(coalesce(p_value, '')), '');
begin
  perform public.require_platform_admin();
  if p_key in ('pay_paybill', 'pay_till') and v is not null and v !~ '^[0-9]{5,8}$' then
    raise exception 'a Paybill or Till number is 5 to 8 digits';
  end if;
  if p_key <> 'pay_note' and length(v) > 120 then
    raise exception 'keep it under 120 characters';
  end if;
  insert into public.platform_settings (key, value)
  values (p_key, v)
  on conflict (key) do update set value = excluded.value;
  perform public.admin_audit('setting_changed', null, null, jsonb_build_object('key', p_key, 'value', v));
end;
$$;

-- The shop's pay code: what the client types as the Paybill account number.
create or replace function public.shop_pay_code(p_shop uuid)
returns text
language sql
immutable
set search_path = public
as $$
  select 'DL' || upper(left(replace(p_shop::text, '-', ''), 6));
$$;

-- ---------------------------------------------------------------------
-- 2. When is a shop paused for not paying?
-- ---------------------------------------------------------------------
-- Plain logic on the values passed in, so it holds no secrets.
create or replace function public.billing_lapsed(p_plan text, p_status text, p_end date, p_grace integer)
returns boolean
language sql
stable
set search_path = public
as $$
  select coalesce(
    p_plan in ('subscription', 'outright')
      and coalesce(p_status, '') <> 'cancelled'
      and p_end is not null
      and p_end + coalesce(p_grace, 14) < public.nairobi_today(),
    false);
$$;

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
  v_lapsed boolean;
begin
  select u.shop_id, s.status,
         public.billing_lapsed(sub.plan_code, sub.status, sub.current_period_end, b.grace_days)
    into v_shop, v_status, v_lapsed
    from public.users u
    join public.shops s on s.id = u.shop_id
    left join public.subscriptions sub on sub.shop_id = s.id
    left join public.billing_settings b on b.id
   where u.id = auth.uid()
     and u.is_active;
  if v_status = 'paused' then
    raise exception 'This shop''s account is paused. Contact the provider of Duka Lite to restore it.'
      using hint = 'shop_paused';
  end if;
  if v_lapsed then
    raise exception 'This shop''s account is paused because its payment is overdue. Pay, or contact the provider of Duka Lite, to restore it.'
      using hint = 'shop_paused';
  end if;
  return v_shop;
end;
$$;

-- ---------------------------------------------------------------------
-- 3. What the shop is told (works while paused — it is how they find out)
-- ---------------------------------------------------------------------
create or replace function public.my_account_status()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with me as (
    select u.role, s.id shop_id, s.name shop_name, s.status, s.paused_reason, s.paused_at,
           sub.plan_code, sub.status sub_status, sub.current_period_end, p.name plan_name,
           coalesce(b.grace_days, 14) grace_days, b.price_monthly, b.free_months_6, b.free_months_12,
           b.price_outright, b.maintenance_yearly,
           public.billing_lapsed(sub.plan_code, sub.status, sub.current_period_end, b.grace_days) lapsed
      from public.users u
      join public.shops s on s.id = u.shop_id
      left join public.subscriptions sub on sub.shop_id = s.id
      left join public.plans p on p.code = sub.plan_code
      left join public.billing_settings b on b.id
     where u.id = auth.uid()
  )
  select jsonb_build_object(
    'shop_name',     me.shop_name,
    'role',          me.role,
    'shop_status',   case when me.status = 'paused' or me.lapsed then 'paused' else 'active' end,
    'paused_reason', case
                       when me.status = 'paused' then me.paused_reason
                       when me.lapsed and me.sub_status = 'trialing' then 'The free trial has ended and no payment has been made'
                       when me.lapsed and me.plan_code = 'outright' then 'The yearly maintenance fee is overdue'
                       when me.lapsed then 'The payment is overdue'
                     end,
    'paused_at',     case
                       when me.status = 'paused' then me.paused_at
                       when me.lapsed then ((me.current_period_end + me.grace_days + 1)::timestamp
                                             at time zone 'Africa/Nairobi')
                     end,
    -- Paused for not paying (not by hand): paying brings it straight back.
    'lapsed',        me.status <> 'paused' and me.lapsed,
    'plan_code',     me.plan_code,
    'plan_name',     me.plan_name,
    'sub_status',    me.sub_status,
    'period_end',    me.current_period_end,
    'today',         public.nairobi_today(),
    'grace_days',    me.grace_days,
    'pause_on',      case when me.plan_code in ('subscription', 'outright') and me.current_period_end is not null
                          then me.current_period_end + me.grace_days + 1 end,
    'prices',        case when me.plan_code in ('subscription', 'outright') then jsonb_build_object(
                       'price_monthly', me.price_monthly, 'free_months_6', me.free_months_6,
                       'free_months_12', me.free_months_12, 'price_outright', me.price_outright,
                       'maintenance_yearly', me.maintenance_yearly) end,
    'pay_code',      public.shop_pay_code(me.shop_id),
    'pay_paybill',   (select value from public.platform_settings where key = 'pay_paybill'),
    'pay_till',      (select value from public.platform_settings where key = 'pay_till'),
    'pay_note',      (select value from public.platform_settings where key = 'pay_note'),
    'is_admin',      public.is_platform_admin(),
    'provider_name', (select value from public.platform_settings where key = 'provider_name'),
    'support_phone', (select value from public.platform_settings where key = 'support_phone'),
    'support_email', (select value from public.platform_settings where key = 'support_email')
  )
  from me;
$$;

-- An OWNER's payment history — also while the shop is paused, so they can
-- see what they last paid. Cashiers get nothing.
create or replace function public.my_payments()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(x order by x.paid_on desc, x.created_at desc), '[]'::jsonb)
    from (
      select sp.id, sp.paid_on, sp.amount, sp.method, sp.reference, sp.kind, sp.months,
             sp.free_months, sp.covers_until, sp.created_at
        from public.subscription_payments sp
        join public.users u on u.shop_id = sp.shop_id
       where u.id = auth.uid() and u.role = 'owner' and u.is_active
       order by sp.paid_on desc, sp.created_at desc
       limit 50
    ) x;
$$;

-- ---------------------------------------------------------------------
-- 4. The admin's billing tiles: how many are paused for not paying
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
  v_grace integer := coalesce((select grace_days from public.billing_settings where id), 14);
begin
  perform public.require_platform_admin();
  return jsonb_build_object(
    'today',              v_today,
    'grace_days',         v_grace,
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
    'unpaid_paused',      (select count(*) from public.subscriptions
                            where public.billing_lapsed(plan_code, status, current_period_end, v_grace)),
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
