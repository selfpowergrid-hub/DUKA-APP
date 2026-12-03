-- =====================================================================
-- 0029_mpesa_payments.sql — M-Pesa payments record themselves
-- =====================================================================
-- Safe to re-run. Paste into the Supabase SQL editor and run once, after 0028.
--
-- Two ways a client's M-Pesa payment now reaches the books with nobody
-- typing it in:
--
--   * THE PAY BUTTON (STK push). The owner picks 1/3/6/12 months (or
--     outright, or maintenance) in Plan & billing and taps Pay; their phone
--     asks for the M-Pesa PIN. Safaricom tells the payment server the
--     result, and the payment is recorded.
--   * THE PAYBILL NOTICE (C2B). A client pays from the M-Pesa menu, with
--     their pay code as the account number. Safaricom tells the payment
--     server; the code finds the shop and the amount says what it was for
--     (it must be one of the list prices). Anything that does not match —
--     a wrong code, an odd amount — waits in the admin for the provider.
--
-- The payment server is this app's own server code on Vercel. It reaches
-- the database with Supabase's SERVICE key, which only it holds; the
-- functions it calls (pay_*) refuse everyone else — they are not granted
-- to signed-in users at all, and they check the caller's role too.
--
-- Every M-Pesa message is kept (mpesa_transactions), once: a receipt
-- number seen twice is recorded once.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Every M-Pesa payment the server is told about
-- ---------------------------------------------------------------------
create table if not exists public.mpesa_transactions (
  id           uuid primary key default gen_random_uuid(),
  source       text not null check (source in ('stk', 'c2b')),
  shop_id      uuid references public.shops (id) on delete set null,
  requested_by uuid,
  kind         text check (kind is null or kind in ('months', 'outright', 'maintenance')),
  months       integer check (months is null or months in (1, 3, 6, 12)),
  amount       numeric(12,2) not null check (amount > 0),
  phone        text check (phone is null or length(phone) <= 64),
  checkout_id  text unique check (checkout_id is null or length(checkout_id) <= 100),
  receipt      text unique check (receipt is null or length(receipt) <= 40),
  bill_ref     text check (bill_ref is null or length(bill_ref) <= 40),
  payer_name   text check (payer_name is null or length(payer_name) <= 120),
  -- pending: STK sent, waiting for the PIN · paid: recorded as a payment ·
  -- failed: cancelled, wrong PIN, timed out · unmatched: money in, but whose
  -- or what for is unclear — the provider decides · ignored: not ours.
  status       text not null default 'pending'
                 check (status in ('pending', 'paid', 'failed', 'unmatched', 'ignored')),
  result       text check (result is null or length(result) <= 300),
  payment_id   uuid references public.subscription_payments (id) on delete set null,
  raw          jsonb,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index if not exists mpesa_transactions_shop_idx on public.mpesa_transactions (shop_id, created_at desc);
create index if not exists mpesa_transactions_status_idx on public.mpesa_transactions (status, created_at desc);
alter table public.mpesa_transactions enable row level security;
revoke all on public.mpesa_transactions from anon, authenticated;

-- The provider switches the Pay button on once M-Pesa is set up.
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
  'provider_name', 'support_phone', 'support_email', 'pay_paybill', 'pay_till', 'pay_note', 'pay_stk'));
alter table public.platform_settings add constraint platform_settings_value_check check (
  value is null or length(value) <= 300);

-- ---------------------------------------------------------------------
-- 2. Only the payment server
-- ---------------------------------------------------------------------
-- Supabase puts the caller's verified token in request.jwt.claims. Only the
-- SERVICE key carries role "service_role"; nobody can mint one without it.
create or replace function public.require_payment_server()
returns void
language plpgsql
stable
set search_path = public
as $$
begin
  if coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '') <> 'service_role' then
    raise exception 'only the payment server may do this';
  end if;
end;
$$;

-- ---------------------------------------------------------------------
-- 3. Recording a payment — one way, whoever records it
-- ---------------------------------------------------------------------
-- 0027's admin_take_payment, minus the admin check, so the payment server
-- records exactly what the provider would. Internal: callers check first.
create or replace function public.apply_payment(
  p_shop      uuid,
  p_kind      text,
  p_months    integer,
  p_amount    numeric,
  p_method    text,
  p_reference text,
  p_paid_on   date,
  p_note      text,
  p_action    text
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
  -- Belt and braces: even if an old migration's grant block is re-run and
  -- hands this to signed-in users, it still records nothing for them.
  if not public.is_platform_admin()
     and coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '') <> 'service_role' then
    raise exception 'only the provider or the payment server may record a payment';
  end if;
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
    if p_months is null or p_months not in (1, 3, 6, 12) then
      raise exception 'choose 1, 3, 6 or 12 months';
    end if;
    if s.plan_code = 'outright' then
      raise exception 'this shop bought Duka Lite outright: record its yearly maintenance instead';
    end if;
    v_free  := case p_months when 6 then b.free_months_6 when 12 then b.free_months_12 else 0 end;
    v_until := (v_base + make_interval(months => p_months))::date;
    v_plan  := 'subscription';
  elsif p_kind = 'outright' then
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

  perform public.admin_audit(coalesce(p_action, 'payment_recorded'), p_shop, null, jsonb_build_object(
    'amount', p_amount, 'method', p_method, 'reference', p_reference, 'kind', p_kind,
    'months', p_months, 'free_months', v_free, 'covers_until', v_until));
  return jsonb_build_object('id', v_id, 'covers_until', v_until, 'free_months', v_free, 'plan', v_plan);
end;
$$;

-- The admin's own button, now through the one way.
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
begin
  perform public.require_platform_admin();
  return public.apply_payment(p_shop, p_kind, p_months, p_amount, p_method, p_reference, p_paid_on, p_note,
                              'payment_recorded');
end;
$$;

-- What a shop's list price is for one kind of payment — null if it cannot
-- pay for that (a free shop, outright not offered, months on an outright).
create or replace function public.pay_price(p_shop uuid, p_kind text, p_months integer)
returns numeric
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  b public.billing_settings%rowtype;
  v_plan text;
begin
  select * into b from public.billing_settings where id;
  select plan_code into v_plan from public.subscriptions where shop_id = p_shop;
  if v_plan is null or v_plan = 'free' then
    return null;
  end if;
  if p_kind = 'months' and v_plan <> 'outright' and p_months in (1, 3, 6, 12) and b.price_monthly is not null then
    return (p_months - case p_months when 6 then b.free_months_6 when 12 then b.free_months_12 else 0 end)
           * b.price_monthly;
  elsif p_kind = 'outright' and v_plan <> 'outright' then
    return b.price_outright;
  elsif p_kind = 'maintenance' and v_plan = 'outright' then
    return b.maintenance_yearly;
  end if;
  return null;
end;
$$;

-- ---------------------------------------------------------------------
-- 4. The Pay button (STK push)
-- ---------------------------------------------------------------------
-- The server asks first: is this person the shop's owner, what does the
-- choice cost? The DATABASE sets the amount — the phone never does.
create or replace function public.pay_stk_start(p_user uuid, p_kind text, p_months integer, p_phone text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_shop   uuid;
  v_name   text;
  v_amount numeric;
  v_id     uuid;
begin
  perform public.require_payment_server();
  select u.shop_id, s.name into v_shop, v_name
    from public.users u
    join public.shops s on s.id = u.shop_id
   where u.id = p_user and u.role = 'owner' and u.is_active;
  if v_shop is null then
    raise exception 'only the shop''s owner can pay for it';
  end if;
  if p_phone is null or p_phone !~ '^254[17][0-9]{8}$' then
    raise exception 'enter the M-Pesa number as +254 and nine digits';
  end if;
  v_amount := public.pay_price(v_shop, p_kind, case when p_kind = 'months' then p_months end);
  if v_amount is null or v_amount <= 0 then
    raise exception 'that is not something this shop can pay for';
  end if;
  -- One request at a time, and not too many a day: each one buzzes a phone.
  if exists (select 1 from public.mpesa_transactions
              where shop_id = v_shop and source = 'stk' and status = 'pending'
                and created_at > now() - interval '90 seconds') then
    raise exception 'a payment request was just sent — check the phone, or try again in a minute';
  end if;
  if (select count(*) from public.mpesa_transactions
       where shop_id = v_shop and source = 'stk' and created_at > now() - interval '1 day') >= 10 then
    raise exception 'too many payment requests today — pay from the M-Pesa menu instead';
  end if;

  insert into public.mpesa_transactions (source, shop_id, requested_by, kind, months, amount, phone, status)
  values ('stk', v_shop, p_user, p_kind, case when p_kind = 'months' then p_months end, v_amount, p_phone, 'pending')
  returning id into v_id;
  return jsonb_build_object('id', v_id, 'amount', v_amount, 'pay_code', public.shop_pay_code(v_shop),
                            'shop_name', v_name);
end;
$$;

-- Safaricom took the request: remember its id, to match the answer.
create or replace function public.pay_stk_sent(p_id uuid, p_checkout text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.require_payment_server();
  update public.mpesa_transactions
     set checkout_id = p_checkout, updated_at = now()
   where id = p_id and status = 'pending';
end;
$$;

-- Safaricom refused the request (or could not be reached).
create or replace function public.pay_stk_not_sent(p_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.require_payment_server();
  update public.mpesa_transactions
     set status = 'failed', result = left(coalesce(p_reason, 'not sent'), 300), updated_at = now()
   where id = p_id and status = 'pending';
end;
$$;

-- Safaricom's answer: paid (with a receipt) or not.
create or replace function public.pay_stk_result(
  p_checkout text,
  p_code     integer,
  p_desc     text,
  p_receipt  text,
  p_amount   numeric,
  p_phone    text,
  p_raw      jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  t   public.mpesa_transactions%rowtype;
  r   jsonb;
begin
  perform public.require_payment_server();
  select * into t from public.mpesa_transactions where checkout_id = p_checkout for update;
  if not found then
    return jsonb_build_object('ok', false, 'why', 'unknown request');
  end if;
  if t.status <> 'pending' then
    return jsonb_build_object('ok', true, 'duplicate', true, 'status', t.status);
  end if;

  if p_code is distinct from 0 then
    update public.mpesa_transactions
       set status = 'failed', result = left(coalesce(p_desc, 'not paid'), 300), raw = p_raw, updated_at = now()
     where id = t.id;
    return jsonb_build_object('ok', true, 'status', 'failed');
  end if;

  -- The same receipt already arrived as a Paybill notice: it is recorded.
  if p_receipt is not null and exists (select 1 from public.mpesa_transactions where receipt = upper(p_receipt)) then
    update public.mpesa_transactions
       set status = 'ignored', result = 'already recorded from the Paybill notice', raw = p_raw, updated_at = now()
     where id = t.id;
    return jsonb_build_object('ok', true, 'status', 'ignored');
  end if;

  if coalesce(p_amount, 0) < t.amount then
    update public.mpesa_transactions
       set status = 'unmatched', receipt = upper(p_receipt), result = 'paid less than was asked',
           raw = p_raw, updated_at = now()
     where id = t.id;
    return jsonb_build_object('ok', true, 'status', 'unmatched');
  end if;

  r := public.apply_payment(t.shop_id, t.kind, t.months, p_amount, 'mpesa', p_receipt, public.nairobi_today(),
                            'M-Pesa, paid in the app', 'payment_mpesa');
  update public.mpesa_transactions
     set status = 'paid', receipt = upper(p_receipt), payment_id = (r ->> 'id')::uuid,
         result = coalesce(p_desc, 'paid'), raw = p_raw, updated_at = now()
   where id = t.id;
  return jsonb_build_object('ok', true, 'status', 'paid', 'covers_until', r ->> 'covers_until');
end;
$$;

-- The owner's phone asks how its request went (works while paused).
create or replace function public.my_pay_request(p_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object('status', t.status, 'result', t.result, 'amount', t.amount, 'receipt', t.receipt,
                            'covers_until', sp.covers_until)
    from public.mpesa_transactions t
    left join public.subscription_payments sp on sp.id = t.payment_id
   where t.id = p_id and t.requested_by = auth.uid();
$$;

-- ---------------------------------------------------------------------
-- 5. The Paybill notice (C2B)
-- ---------------------------------------------------------------------
-- What an amount buys this shop: the list price it equals exactly. The
-- longest term wins a tie. Nothing if it equals none.
create or replace function public.pay_match(p_shop uuid, p_amount numeric)
returns table (kind text, months integer)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  m integer;
begin
  foreach m in array array[12, 6, 3, 1] loop
    if public.pay_price(p_shop, 'months', m) = p_amount then
      return query select 'months'::text, m;
      return;
    end if;
  end loop;
  if public.pay_price(p_shop, 'outright', null) = p_amount then
    return query select 'outright'::text, null::integer;
    return;
  end if;
  if public.pay_price(p_shop, 'maintenance', null) = p_amount then
    return query select 'maintenance'::text, null::integer;
  end if;
end;
$$;

create or replace function public.pay_c2b(
  p_trans_id   text,
  p_amount     numeric,
  p_bill_ref   text,
  p_phone      text,
  p_name       text,
  p_trans_time text,
  p_raw        jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ref   text := upper(regexp_replace(coalesce(p_bill_ref, ''), '[^A-Za-z0-9]', '', 'g'));
  v_shop  uuid;
  v_n     integer;
  v_kind  text;
  v_month integer;
  v_paid  date := public.nairobi_today();
  v_id    uuid;
  r       jsonb;
begin
  perform public.require_payment_server();
  if p_trans_id is null or btrim(p_trans_id) = '' or coalesce(p_amount, 0) <= 0 then
    raise exception 'not a payment';
  end if;
  if exists (select 1 from public.mpesa_transactions where receipt = upper(btrim(p_trans_id))) then
    return jsonb_build_object('ok', true, 'duplicate', true);
  end if;
  if p_trans_time ~ '^[0-9]{8}' then
    v_paid := to_date(left(p_trans_time, 8), 'YYYYMMDD');
  end if;

  select count(*), min(s.id::text)::uuid into v_n, v_shop
    from public.shops s
   where public.shop_pay_code(s.id) = v_ref;
  if v_n <> 1 then
    v_shop := null;
  end if;

  insert into public.mpesa_transactions (source, shop_id, amount, phone, receipt, bill_ref, payer_name, status, raw)
  values ('c2b', v_shop, p_amount, left(p_phone, 64), upper(btrim(p_trans_id)), left(p_bill_ref, 40),
          left(p_name, 120), 'unmatched', p_raw)
  returning id into v_id;

  if v_shop is null then
    update public.mpesa_transactions
       set result = case when v_n > 1 then 'the account number fits more than one shop'
                         else 'no shop has this account number' end
     where id = v_id;
    return jsonb_build_object('ok', true, 'status', 'unmatched');
  end if;

  select x.kind, x.months into v_kind, v_month from public.pay_match(v_shop, p_amount) x;
  if v_kind is null then
    update public.mpesa_transactions
       set result = 'the amount is not one of the list prices for this shop'
     where id = v_id;
    return jsonb_build_object('ok', true, 'status', 'unmatched');
  end if;

  r := public.apply_payment(v_shop, v_kind, v_month, p_amount, 'mpesa', p_trans_id, v_paid,
                            'M-Pesa Paybill', 'payment_mpesa');
  update public.mpesa_transactions
     set status = 'paid', kind = v_kind, months = v_month, payment_id = (r ->> 'id')::uuid,
         result = 'recorded', updated_at = now()
   where id = v_id;
  return jsonb_build_object('ok', true, 'status', 'paid', 'covers_until', r ->> 'covers_until');
end;
$$;

-- ---------------------------------------------------------------------
-- 6. The provider sorts out what did not match
-- ---------------------------------------------------------------------
create or replace function public.admin_mpesa_list()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  perform public.require_platform_admin();
  return coalesce((
    select jsonb_agg(x order by x.created_at desc)
      from (select t.id, t.source, t.shop_id, s.name shop_name, t.kind, t.months, t.amount, t.phone,
                   t.receipt, t.bill_ref, t.payer_name, t.status, t.result, t.created_at
              from public.mpesa_transactions t
              left join public.shops s on s.id = t.shop_id
             where t.status = 'unmatched'
                or t.created_at > now() - interval '30 days'
             order by t.created_at desc
             limit 200) x), '[]'::jsonb);
end;
$$;

create or replace function public.admin_mpesa_apply(p_tx uuid, p_shop uuid, p_kind text, p_months integer)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  t public.mpesa_transactions%rowtype;
  r jsonb;
begin
  perform public.require_platform_admin();
  select * into t from public.mpesa_transactions where id = p_tx for update;
  if not found or t.status <> 'unmatched' then
    raise exception 'that M-Pesa payment is not waiting to be sorted out';
  end if;
  r := public.apply_payment(p_shop, p_kind, case when p_kind = 'months' then p_months end, t.amount, 'mpesa',
                            t.receipt, t.created_at::date, 'M-Pesa, matched by hand', 'payment_recorded');
  update public.mpesa_transactions
     set status = 'paid', shop_id = p_shop, kind = p_kind, months = case when p_kind = 'months' then p_months end,
         payment_id = (r ->> 'id')::uuid, result = 'matched by hand', updated_at = now()
   where id = p_tx;
  return r;
end;
$$;

create or replace function public.admin_mpesa_ignore(p_tx uuid, p_note text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.require_platform_admin();
  update public.mpesa_transactions
     set status = 'ignored', result = left(coalesce(nullif(btrim(p_note), ''), 'set aside by the provider'), 300),
         updated_at = now()
   where id = p_tx and status = 'unmatched';
  if not found then
    raise exception 'that M-Pesa payment is not waiting to be sorted out';
  end if;
  perform public.admin_audit('mpesa_ignored', null, null, jsonb_build_object('tx', p_tx, 'note', p_note));
end;
$$;

-- ---------------------------------------------------------------------
-- 7. The shop is told whether the Pay button is on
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
    'pay_stk',       coalesce((select value = 'on' from public.platform_settings where key = 'pay_stk'), false),
    'is_admin',      public.is_platform_admin(),
    'provider_name', (select value from public.platform_settings where key = 'provider_name'),
    'support_phone', (select value from public.platform_settings where key = 'support_phone'),
    'support_email', (select value from public.platform_settings where key = 'support_email')
  )
  from me;
$$;


-- ---------------------------------------------------------------------
-- Who may call what (0018's block — every migration that adds a function)
-- ---------------------------------------------------------------------
-- From 0029 the internal list also holds the payment server's functions:
-- no signed-in user may call them (the service key keeps its own grant),
-- and each checks for the service role besides.
do $$
declare
  f record;
  internal text[] := array[
    'seed_default_units', 'recompute_product_quantity', 'join_invited_shop', 'write_activity',
    'admin_audit', 'require_platform_admin',
    'require_payment_server', 'apply_payment', 'pay_price', 'pay_match',
    'pay_stk_start', 'pay_stk_sent', 'pay_stk_not_sent', 'pay_stk_result', 'pay_c2b'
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
  -- The payment server's key. (Supabase grants it everything by default; said
  -- here so a database without that default still works.)
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    for f in
      select p.oid::regprocedure as sig from pg_proc p
       where p.pronamespace = 'public'::regnamespace
         and p.proname in ('require_payment_server', 'apply_payment', 'pay_price', 'pay_match',
                           'pay_stk_start', 'pay_stk_sent', 'pay_stk_not_sent', 'pay_stk_result', 'pay_c2b')
    loop
      execute format('grant execute on function %s to service_role', f.sig);
    end loop;
  end if;
end $$;
