-- =====================================================================
-- 0024_admin_every_account.sql — the admin list shows EVERY sign-in
-- =====================================================================
-- Safe to re-run. Paste into the Supabase SQL editor and run once, after 0023.
--
-- 0023's list started from the app's own people (public.users), so it left
-- out anyone with an account who never became part of a shop: a cashier who
-- was invited but has not confirmed their email, an invite that was revoked,
-- a sign-up that went wrong. Supabase's Authentication → Users shows them;
-- the admin should too. Now it starts from auth.users — every email that can
-- sign in — and shows the shop where there is one.
--
-- Also: a temporary password can be set for such an account (0023 refused
-- anyone without a shop), and admin_person_detail() describes one account
-- whether or not it has a shop.
-- =====================================================================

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
    select au.id,
           coalesce(u.full_name, au.raw_user_meta_data ->> 'full_name')::text,
           coalesce(u.email, au.email)::text,
           coalesce(u.phone, au.raw_user_meta_data ->> 'phone')::text,
           u.role::text,
           coalesce(u.is_active, false),
           coalesce(u.created_at, (to_jsonb(au) ->> 'created_at')::timestamptz),
           (to_jsonb(au) ->> 'last_sign_in_at')::timestamptz,
           (to_jsonb(au) ->> 'email_confirmed_at') is not null,
           s.id, s.name, s.status, sub.plan_code, sub.status, sub.current_period_end
      from auth.users au
      left join public.users u on u.id = au.id
      left join public.shops s on s.id = u.shop_id
      left join public.subscriptions sub on sub.shop_id = s.id
     order by s.name nulls last, (u.role = 'owner') desc nulls last,
              coalesce(u.created_at, (to_jsonb(au) ->> 'created_at')::timestamptz);
end;
$$;

-- One account, with or without a shop.
create or replace function public.admin_person_detail(p_user uuid)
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
  select jsonb_build_object(
           'user_id',         au.id,
           'email',           coalesce(u.email, au.email),
           'full_name',       coalesce(u.full_name, au.raw_user_meta_data ->> 'full_name'),
           'phone',           coalesce(u.phone, au.raw_user_meta_data ->> 'phone'),
           'shop_name_given', au.raw_user_meta_data ->> 'shop_name',
           'created_at',      to_jsonb(au) ->> 'created_at',
           'last_sign_in_at', to_jsonb(au) ->> 'last_sign_in_at',
           'email_confirmed', (to_jsonb(au) ->> 'email_confirmed_at') is not null,
           'shop_id',         u.shop_id,
           'role',            u.role,
           'is_active',       u.is_active,
           'invited_by',      (select s.name from public.pending_invites pi
                                 join public.shops s on s.id = pi.shop_id
                                where pi.email = lower(au.email))
         )
    into v
    from auth.users au
    left join public.users u on u.id = au.id
   where au.id = p_user;
  if v is null then
    raise exception 'no such person';
  end if;
  return v;
end;
$$;

-- 0023's, but for any account that can sign in, shop or not.
create or replace function public.admin_set_password(p_user uuid, p_password text)
returns void
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  perform public.require_platform_admin();
  if length(coalesce(p_password, '')) < 8 then
    raise exception 'a password needs at least 8 characters';
  end if;

  update auth.users
     set encrypted_password = crypt(p_password, gen_salt('bf')),
         updated_at         = now()
   where id = p_user;
  if not found then
    raise exception 'no such person';
  end if;

  perform public.admin_audit('password_set',
                             (select shop_id from public.users where id = p_user),
                             p_user, '{}'::jsonb);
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
