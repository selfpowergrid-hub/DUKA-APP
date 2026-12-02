-- =====================================================================
-- 0021_column_permissions.sql — URGENT: a cashier could make themselves owner
-- =====================================================================
-- Safe to re-run. Paste into the Supabase SQL editor and run as soon as
-- possible. The last statement prints anyone who may already have used the
-- hole — read its result.
--
-- Found by the live attack test (test/live-attack.check.mjs), 2 Dec 2026.
--
-- The migrations meant users to be able to change only their own name:
--     grant update (full_name) on public.users to authenticated;
-- But Supabase grants every signed-in user FULL update rights on every new
-- table by default, and a table-wide grant overrides a column list. What was
-- left was the row rule — "you may update your own row" — which does not care
-- WHICH column. So any cashier could send one request setting their own
-- `role` to 'owner', and from then on was the owner: staff, prices, the
-- activity log, flagged sales, everything.
--
-- The local tests did not catch it because the test database does not add
-- Supabase's default grants. test/security.test.mjs now does, so they would.
--
-- Fixed here, twice over for the part that matters most:
--   1. users: column grants restored, AND a guard trigger that refuses any
--      change to role, shop, access or email made from the app, whatever the
--      grants say. Owners change those only through the owner-only functions.
--   2. expenses and product_batches: the column lists the migrations meant.
--   3. products.quantity: only the stock ledger may move it (a guard, because
--      the app's product upsert legitimately sends id and shop_id, so a
--      column list cannot be used here).
--   4. Signed-out visitors (`anon`) lose every table privilege. They never
--      needed one; the row rules were the only thing in the way.
-- =====================================================================


-- ---------------------------------------------------------------------
-- 1. users
-- ---------------------------------------------------------------------
revoke update on public.users from anon, authenticated;
grant update (full_name) on public.users to authenticated;

-- current_user is 'authenticated' (or 'anon') for a request from the app, and
-- the function's owner inside a SECURITY DEFINER function such as
-- remove_attendant() or join_invited_shop(), which is how those still work.
create or replace function public.guard_user_row()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if current_user in ('authenticated', 'anon') and (
       new.id             is distinct from old.id
    or new.shop_id        is distinct from old.shop_id
    or new.role           is distinct from old.role
    or new.is_active      is distinct from old.is_active
    or new.deactivated_at is distinct from old.deactivated_at
    or new.deactivated_by is distinct from old.deactivated_by
    or new.email          is distinct from old.email
  ) then
    raise exception 'a person''s role, shop and access can only be changed by the shop owner';
  end if;
  return new;
end;
$$;

drop trigger if exists users_guard on public.users;
create trigger users_guard
  before update on public.users
  for each row execute function public.guard_user_row();


-- ---------------------------------------------------------------------
-- 2. Column lists the migrations meant
-- ---------------------------------------------------------------------
-- An expense is voided, never edited (0013): only the void fields move.
revoke update on public.expenses from anon, authenticated;
grant update (voided_at, void_reason, updated_at) on public.expenses to authenticated;

-- A batch's number and product are its identity; only its expiry and note are
-- corrected (0012). sync_batch() also stamps synced_at.
revoke update on public.product_batches from anon, authenticated;
grant update (expiry_date, note, updated_at, synced_at) on public.product_batches to authenticated;


-- ---------------------------------------------------------------------
-- 3. Stock quantity is the ledger's, not anybody's to type
-- ---------------------------------------------------------------------
-- products.quantity is the sum of stock_movements (0001). apply_stock_movement()
-- and recompute_product_quantity() maintain it as SECURITY DEFINER, so they
-- pass; a value sent from the app is ignored rather than refused, because the
-- app's product edits never mean to send one.
create or replace function public.guard_product_quantity()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if current_user in ('authenticated', 'anon') then
    if tg_op = 'INSERT' then
      new.quantity := 0;
    else
      new.quantity := old.quantity;
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists products_quantity_guard on public.products;
create trigger products_quantity_guard
  before insert or update on public.products
  for each row execute function public.guard_product_quantity();


-- ---------------------------------------------------------------------
-- 4. Signed-out visitors need nothing
-- ---------------------------------------------------------------------
do $$
declare t record;
begin
  for t in select c.oid::regclass as rel
             from pg_class c
            where c.relnamespace = 'public'::regnamespace
              and c.relkind in ('r', 'v', 'm', 'p')
  loop
    execute format('revoke all on %s from anon', t.rel);
  end loop;
end $$;
alter default privileges in schema public revoke all on tables from anon;


-- ---------------------------------------------------------------------
-- 5. Who may call what (0018's block — every migration that adds a function)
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


-- ---------------------------------------------------------------------
-- 6. The security test's own account made itself owner of its test shop
--    while proving the hole. Put it back. (Matches nothing on any other
--    database.)
-- ---------------------------------------------------------------------
update public.users
   set role = 'attendant'
 where email = 'zz-sectest-cashier-a@example.com'
   and role = 'owner';


-- ---------------------------------------------------------------------
-- 7. READ THIS RESULT: has anyone used the hole?
-- ---------------------------------------------------------------------
-- A shop's real owner is the person who created it, so they are its earliest
-- user. Any OTHER owner became one some other way. Expect no rows. If a real
-- shop appears, that person made themselves owner: see
-- docs/security/RUNBOOK.md, and ask before changing anything.
select s.name   as shop,
       u.email,
       u.full_name,
       u.created_at as joined
  from public.users u
  join public.shops s on s.id = u.shop_id
 where u.role = 'owner'
   and u.created_at > (select min(x.created_at) from public.users x where x.shop_id = u.shop_id)
 order by s.name, u.created_at;
