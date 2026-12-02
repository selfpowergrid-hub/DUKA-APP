-- =====================================================================
-- 0020_activity_log.sql — who changed what, and repeated M-Pesa codes
-- =====================================================================
-- Safe to re-run. Paste into the Supabase SQL editor and run once, after 0018.
--
-- Money already leaves a trail: sales, refunds, stock movements, debts and
-- expenses are append-only ledgers that carry who recorded them. What did not
-- leave one were the decisions AROUND the money:
--
--   * a price changed (and changed back),
--   * a cashier invited, joined, removed or brought back,
--   * unsent work given up on — a sale that never reached the server leaves
--     no record of itself except on the phone that discarded it.
--
-- They go in activity_log, written only by the database (and, for the phone's
-- own actions, through one narrow function), readable only by the owner, and
-- impossible to edit or delete — for the owner too.
--
-- Also: a sale whose M-Pesa code was already used on another sale is noted in
-- sale_flags. One payment, two sales, is the classic way to pocket the
-- second customer's cash.
-- =====================================================================


-- ---------------------------------------------------------------------
-- 1. The log
-- ---------------------------------------------------------------------
create table if not exists public.activity_log (
  id        uuid primary key default gen_random_uuid(),
  shop_id   uuid not null references public.shops (id) on delete restrict,
  -- Who did it. No foreign key on purpose: an entry must never fail to be
  -- written. NULL means nobody signed in did it (a sign-up, a confirmation).
  actor_id  uuid,
  action    text not null check (action in (
              'product_added', 'product_changed',
              'portion_added', 'portion_changed', 'portion_removed',
              'staff_invited', 'invite_revoked', 'staff_joined',
              'staff_removed', 'staff_reinstated', 'staff_role_changed',
              'unsent_discarded', 'unsent_requeued'
            )),
  entity_id uuid,
  detail    jsonb not null default '{}'::jsonb,
  at        timestamptz not null default now()
);
create index if not exists activity_log_shop_at_idx on public.activity_log (shop_id, at desc);

alter table public.activity_log enable row level security;

drop policy if exists activity_log_select on public.activity_log;
create policy activity_log_select on public.activity_log
  for select to authenticated
  using (shop_id = public.current_shop_id() and public.is_owner());

-- Read-only to every client. RLS already refuses writes (there is no write
-- policy), but TRUNCATE is not covered by RLS at all, so take the grants away.
revoke insert, update, delete, truncate on public.activity_log from anon, authenticated;
grant select on public.activity_log to authenticated;

-- And nobody — not the owner, not a migration typed in a hurry — rewrites it.
create or replace function public.activity_log_is_append_only()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  raise exception 'the activity log cannot be changed or deleted';
end;
$$;
drop trigger if exists activity_log_no_change on public.activity_log;
create trigger activity_log_no_change
  before update or delete on public.activity_log
  for each row execute function public.activity_log_is_append_only();
drop trigger if exists activity_log_no_truncate on public.activity_log;
create trigger activity_log_no_truncate
  before truncate on public.activity_log
  for each statement execute function public.activity_log_is_append_only();

-- The same belt-and-braces for 0018's sale notes: rows are written by the
-- check, reviewed through review_sale_flags(), and nothing else.
revoke insert, update, delete, truncate on public.sale_flags from anon, authenticated;

create or replace function public.write_activity(
  p_shop   uuid,
  p_action text,
  p_entity uuid,
  p_detail jsonb
)
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.activity_log (shop_id, actor_id, action, entity_id, detail)
  values (p_shop, auth.uid(), p_action, p_entity, coalesce(p_detail, '{}'::jsonb));
$$;


-- ---------------------------------------------------------------------
-- 2. Prices and products
-- ---------------------------------------------------------------------
create or replace function public.log_product()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_changes jsonb := '{}'::jsonb;
begin
  if tg_op = 'INSERT' then
    perform public.write_activity(new.shop_id, 'product_added', new.id, jsonb_build_object(
      'name', new.name, 'selling_price', new.selling_price, 'buying_price', new.buying_price));
    return null;
  end if;

  -- A change made INSIDE another trigger is the stock ledger at work: the
  -- quantity, and the weighted-average cost a delivery moves. Those are
  -- arithmetic, not anybody's decision, and they are in stock_movements.
  if pg_trigger_depth() > 1 then
    return null;
  end if;

  if new.name is distinct from old.name then
    v_changes := v_changes || jsonb_build_object('name', jsonb_build_array(old.name, new.name));
  end if;
  if new.selling_price is distinct from old.selling_price then
    v_changes := v_changes || jsonb_build_object('selling_price', jsonb_build_array(old.selling_price, new.selling_price));
  end if;
  if new.buying_price is distinct from old.buying_price then
    v_changes := v_changes || jsonb_build_object('buying_price', jsonb_build_array(old.buying_price, new.buying_price));
  end if;
  if new.is_active is distinct from old.is_active then
    v_changes := v_changes || jsonb_build_object('is_active', jsonb_build_array(old.is_active, new.is_active));
  end if;

  if v_changes <> '{}'::jsonb then
    perform public.write_activity(new.shop_id, 'product_changed', new.id,
      jsonb_build_object('name', new.name, 'changes', v_changes));
  end if;
  return null;
end;
$$;

drop trigger if exists products_activity on public.products;
create trigger products_activity
  after insert or update on public.products
  for each row execute function public.log_product();

create or replace function public.log_portion()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  r      public.product_portions%rowtype := case when tg_op = 'DELETE' then old else new end;
  v_name text;
begin
  select p.name into v_name from public.products p where p.id = r.product_id;

  if tg_op = 'INSERT' then
    perform public.write_activity(r.shop_id, 'portion_added', r.product_id, jsonb_build_object(
      'product', v_name, 'portion', r.name, 'price', r.price));
  elsif tg_op = 'DELETE' then
    perform public.write_activity(r.shop_id, 'portion_removed', r.product_id, jsonb_build_object(
      'product', v_name, 'portion', r.name, 'price', r.price));
  elsif new.price is distinct from old.price or new.name is distinct from old.name
     or new.factor is distinct from old.factor then
    perform public.write_activity(r.shop_id, 'portion_changed', r.product_id, jsonb_build_object(
      'product', v_name, 'portion', new.name, 'old_portion', old.name,
      'price', jsonb_build_array(old.price, new.price)));
  end if;
  return null;
end;
$$;

drop trigger if exists portions_activity on public.product_portions;
create trigger portions_activity
  after insert or update or delete on public.product_portions
  for each row execute function public.log_portion();


-- ---------------------------------------------------------------------
-- 3. Staff
-- ---------------------------------------------------------------------
create or replace function public.log_staff()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_who jsonb := jsonb_build_object('name', new.full_name, 'email', new.email, 'role', new.role);
begin
  if tg_op = 'INSERT' then
    perform public.write_activity(new.shop_id, 'staff_joined', new.id, v_who);
  elsif new.is_active is distinct from old.is_active then
    perform public.write_activity(new.shop_id,
      case when new.is_active then 'staff_reinstated' else 'staff_removed' end, new.id, v_who);
  elsif new.role is distinct from old.role then
    perform public.write_activity(new.shop_id, 'staff_role_changed', new.id,
      v_who || jsonb_build_object('from', old.role));
  end if;
  return null;
end;
$$;

drop trigger if exists users_activity on public.users;
create trigger users_activity
  after insert or update on public.users
  for each row execute function public.log_staff();

create or replace function public.log_invite()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    perform public.write_activity(new.shop_id, 'staff_invited', null,
      jsonb_build_object('email', new.email, 'name', new.full_name));
    return null;
  end if;

  -- An invite also disappears when it is USED. That is not a revocation, and
  -- the join is logged by users_activity. Checked at commit (this trigger is
  -- deferred) because 0015's sign-up deletes the invite BEFORE adding the
  -- user, and 0019's adds the user first — this must be right for both.
  if not exists (
    select 1 from public.users u
     where u.shop_id = old.shop_id and lower(u.email) = old.email
  ) then
    perform public.write_activity(old.shop_id, 'invite_revoked', null,
      jsonb_build_object('email', old.email, 'name', old.full_name));
  end if;
  return null;
end;
$$;

drop trigger if exists invites_activity on public.pending_invites;
drop trigger if exists invites_added_activity on public.pending_invites;
create trigger invites_added_activity
  after insert on public.pending_invites
  for each row execute function public.log_invite();
drop trigger if exists invites_gone_activity on public.pending_invites;
create constraint trigger invites_gone_activity
  after delete on public.pending_invites
  deferrable initially deferred
  for each row execute function public.log_invite();


-- ---------------------------------------------------------------------
-- 4. What the phone did with work it could not send
-- ---------------------------------------------------------------------
-- The one way a client writes to the log, and only these two actions. The
-- phone queues the entry like any other, so a discard made offline is still
-- recorded; the client's id makes a retry harmless. Anyone in the shop may
-- write one — a cashier giving up on a sale is exactly what this is for.
create or replace function public.log_event(p_event jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_shop   uuid := public.current_shop_id();
  v_id     uuid := (p_event ->> 'id')::uuid;
  v_action text := p_event ->> 'action';
  v_d      jsonb := coalesce(p_event -> 'detail', '{}'::jsonb);
begin
  if v_shop is null then
    raise exception 'no shop for current user';
  end if;
  if v_action not in ('unsent_discarded', 'unsent_requeued') then
    raise exception 'that activity cannot be recorded from a device';
  end if;

  -- Only known fields, and short: this is a log line, not a document store.
  insert into public.activity_log (id, shop_id, actor_id, action, entity_id, detail, at)
  values (
    v_id, v_shop, auth.uid(), v_action,
    nullif(p_event ->> 'entity_id', '')::uuid,
    jsonb_strip_nulls(jsonb_build_object(
      'kind',        left(v_d ->> 'kind', 40),
      'summary',     left(v_d ->> 'summary', 200),
      'error',       left(v_d ->> 'error', 300),
      'amount',      case when jsonb_typeof(v_d -> 'amount') = 'number' then v_d -> 'amount' end,
      'happened_at', left(v_d ->> 'happened_at', 40)
    )),
    now()
  )
  on conflict (id) do nothing;
  return v_id;
end;
$$;


-- ---------------------------------------------------------------------
-- 5. A repeated M-Pesa code
-- ---------------------------------------------------------------------
alter table public.sale_flags
  add column if not exists related_sale_id uuid references public.sales (id) on delete set null;

alter table public.sale_flags drop constraint if exists sale_flags_kind_check;
alter table public.sale_flags add constraint sale_flags_kind_check check (kind in (
  'below_list_price', 'line_total_mismatch', 'total_mismatch', 'duplicate_mpesa_code'
));

create index if not exists sales_mpesa_code_idx
  on public.sales (shop_id, upper(btrim(mpesa_code)))
  where mpesa_code is not null;

-- 0018's check, plus the code. Unchanged otherwise, including the rule that
-- the check can never cost a sale.
create or replace function public.check_sale()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_sum   numeric;
  v_list  numeric;
  v_other uuid;
  r       record;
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
      if abs(round(r.unit_price * r.quantity, 2) - r.line_total) > 0.01 then
        insert into public.sale_flags (shop_id, sale_id, sale_item_id, kind, expected, actual)
        values (new.shop_id, new.id, r.id, 'line_total_mismatch',
                round(r.unit_price * r.quantity, 2), r.line_total)
        on conflict do nothing;
      end if;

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

    -- One M-Pesa payment, two sales. Whichever reaches the server second is
    -- the one noted, pointing at the other: phones sync in any order.
    if nullif(btrim(coalesce(new.mpesa_code, '')), '') is not null then
      select s.id into v_other
        from public.sales s
       where s.shop_id = new.shop_id
         and s.id <> new.id
         and s.mpesa_code is not null
         and upper(btrim(s.mpesa_code)) = upper(btrim(new.mpesa_code))
       order by s.created_at
       limit 1;
      if v_other is not null then
        insert into public.sale_flags (shop_id, sale_id, kind, actual, related_sale_id)
        values (new.shop_id, new.id, 'duplicate_mpesa_code', new.total, v_other)
        on conflict do nothing;
      end if;
    end if;
  exception when others then
    raise warning 'check_sale(%) skipped: %', new.id, sqlerrm;
  end;
  return null;
end;
$$;


-- ---------------------------------------------------------------------
-- 6. Who may call what (0018's block, again — every migration that adds a
--    function ends with it)
-- ---------------------------------------------------------------------
do $$
declare
  f record;
  internal text[] := array[
    'seed_default_units', 'recompute_product_quantity', 'join_invited_shop',
    -- writes a log line as whoever is signed in, with any action: internal
    'write_activity', 'admin_audit', 'require_platform_admin'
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
