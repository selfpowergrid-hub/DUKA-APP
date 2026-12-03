-- =====================================================================
-- 0026_admin_delete_account.sql — the provider can delete an account for good
-- =====================================================================
-- Safe to re-run. Paste into the Supabase SQL editor and run once, after 0025.
--
-- Two ways, both for the provider's admins only, both recorded:
--
--   admin_delete_shop(shop, typed_name)
--     A whole client: the shop, EVERYTHING recorded in it (sales, products,
--     customers, debts, stock, suppliers, expenses, photos, its activity log,
--     its plan and payments) and every login in it. The provider must type
--     the shop's name exactly; the database checks it, not only the page.
--
--   admin_delete_person(user, typed_email)
--     One login that is in no shop — a sign-up that never finished, an
--     invitation that went nowhere. Someone IN a shop is not deleted this
--     way: an owner goes with their shop, and a cashier's sales must keep
--     their name (switch the cashier off instead).
--
-- What stays: the admin's own trail (platform_audit) keeps one line saying
-- the shop was deleted, by whom, and how much was in it — counts and the
-- payment total, not the people's names or emails.
--
-- How: every table that holds a shop's data has a shop_id, and each one
-- refuses (on delete restrict) to lose a shop that still has rows, and the
-- activity log refuses any delete at all. So the rows are removed with
-- triggers and those checks paused for this one transaction
-- (session_replication_role = replica, the same setting Supabase's own data
-- tools use), from EVERY public table with a shop_id — found by name, so a
-- table added later is not missed. Then the checks come back on, the logins
-- are removed the normal way, and nothing of the shop is left anywhere —
-- the function checks that before it finishes, or undoes the lot.
-- =====================================================================

create or replace function public.admin_delete_shop(p_shop uuid, p_confirm_name text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_shop   public.shops%rowtype;
  v_people uuid[];
  v_detail jsonb;
  t        record;
  n        bigint;
begin
  perform public.require_platform_admin();

  select * into v_shop from public.shops where id = p_shop for update;
  if not found then
    raise exception 'no such shop';
  end if;
  if btrim(coalesce(p_confirm_name, '')) is distinct from btrim(v_shop.name) then
    raise exception 'type the shop''s name exactly to delete it';
  end if;

  select coalesce(array_agg(id), '{}') into v_people from public.users where shop_id = p_shop;
  if exists (select 1 from public.platform_admins where user_id = any (v_people)) then
    raise exception 'one of this shop''s people is a Duka Lite admin; remove them from the admins first';
  end if;

  -- What was there, for the admin's trail: counts, not people.
  v_detail := jsonb_build_object(
    'shop_name',  v_shop.name,
    'created_at', v_shop.created_at,
    'people',     cardinality(v_people),
    'products',   (select count(*) from public.products where shop_id = p_shop),
    'customers',  (select count(*) from public.customers where shop_id = p_shop),
    'sales',      (select count(*) from public.sales where shop_id = p_shop),
    'payments',   (select count(*) from public.subscription_payments where shop_id = p_shop),
    'paid_total', (select coalesce(sum(amount), 0) from public.subscription_payments where shop_id = p_shop)
  );

  -- Checks and triggers off, for this transaction only.
  set local session_replication_role = replica;
  for t in
    select c.table_name
      from information_schema.columns c
      join information_schema.tables tb
        on tb.table_schema = c.table_schema and tb.table_name = c.table_name
     where c.table_schema = 'public'
       and c.column_name = 'shop_id'
       and tb.table_type = 'BASE TABLE'
       and c.table_name not in ('platform_audit', 'users')
  loop
    execute format('delete from public.%I where shop_id = $1', t.table_name) using p_shop;
  end loop;
  delete from public.users where shop_id = p_shop;
  delete from public.shops where id = p_shop;
  set local session_replication_role = origin;

  -- The logins, the normal way: their sessions and identities go with them.
  delete from auth.users where id = any (v_people);

  -- Nothing of the shop may be left. Undo everything if anything is.
  for t in
    select c.table_name
      from information_schema.columns c
      join information_schema.tables tb
        on tb.table_schema = c.table_schema and tb.table_name = c.table_name
     where c.table_schema = 'public'
       and c.column_name = 'shop_id'
       and tb.table_type = 'BASE TABLE'
       and c.table_name <> 'platform_audit'
  loop
    execute format('select count(*) from public.%I where shop_id = $1', t.table_name) into n using p_shop;
    if n > 0 then
      raise exception 'could not delete everything (% rows left in %); nothing was deleted', n, t.table_name;
    end if;
  end loop;

  perform public.admin_audit('shop_deleted', p_shop, null, v_detail);
  return v_detail;
end;
$$;

create or replace function public.admin_delete_person(p_user uuid, p_confirm_email text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_email text;
begin
  perform public.require_platform_admin();

  select email into v_email from auth.users where id = p_user;
  if not found then
    raise exception 'no such person';
  end if;
  if lower(btrim(coalesce(p_confirm_email, ''))) is distinct from lower(btrim(coalesce(v_email, ''))) then
    raise exception 'type their email exactly to delete the account';
  end if;
  if p_user = auth.uid() then
    raise exception 'you cannot delete your own admin account';
  end if;
  if exists (select 1 from public.platform_admins where user_id = p_user) then
    raise exception 'this is a Duka Lite admin account; it cannot be deleted here';
  end if;
  if exists (select 1 from public.users where id = p_user) then
    raise exception 'this person is in a shop: delete the whole client, or switch their sign-in off';
  end if;

  -- A shop's invitation to this email is the shop owner's, and is left alone.
  delete from auth.users where id = p_user;

  perform public.admin_audit('person_deleted', null, p_user, '{}'::jsonb);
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
