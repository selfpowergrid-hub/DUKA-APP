-- =====================================================================
-- 0025_paused_shop_contact.sql — a paused shop is told who it is and why
-- =====================================================================
-- Safe to re-run. Paste into the Supabase SQL editor and run once, after 0024.
--
-- When the provider pauses a shop, the people in it are refused at sign-in.
-- The sign-in page now shows them a proper explanation: the shop's name, the
-- reason, and the provider's phone, WhatsApp and email. my_account_status()
-- (0023) already gave the reason and the contacts; this adds the shop's name
-- and the person's role, so a cashier can be told to involve their owner.
--
-- Nothing else changes. It still answers only about the caller's own shop,
-- and still does not go through current_shop_id(), which refuses a paused
-- shop — that is the whole point of it.
-- =====================================================================

create or replace function public.my_account_status()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'shop_name',     s.name,
    'role',          u.role,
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
