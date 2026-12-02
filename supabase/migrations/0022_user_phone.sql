-- =====================================================================
-- 0022_user_phone.sql — a phone number on every account, +254 and nine digits
-- =====================================================================
-- Safe to re-run. Paste into the Supabase SQL editor and run once.
--
-- Sign-up now asks for a phone number as well as the email. It is stored in
-- one international form only: "+254" followed by nine digits
-- (+254712345678). The app converts whatever was typed (0712…, 254712…);
-- the database refuses anything else, so the column never holds a number in
-- some other shape that a later SMS or WhatsApp feature would have to guess at.
--
-- It is NULL for accounts made before this, and for cashiers added by the
-- owner; each person can add or change their own in Settings → Your details.
-- =====================================================================

alter table public.users add column if not exists phone text;

alter table public.users drop constraint if exists users_phone_format;
alter table public.users
  add constraint users_phone_format
  check (phone is null or phone ~ '^\+254[1-9][0-9]{8}$');

-- The sign-up form sends the number with the rest of the sign-up details
-- (auth.users.raw_user_meta_data). Copy it onto the new users row as it is
-- made. A separate trigger rather than an edit to handle_new_user(), so it
-- works the same whether that function is 0015's or 0019's. A malformed value
-- is dropped, never allowed to fail a sign-up.
create or replace function public.user_phone_from_signup()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v text;
begin
  if new.phone is null then
    select au.raw_user_meta_data ->> 'phone' into v
      from auth.users au
     where au.id = new.id;
    if v ~ '^\+254[1-9][0-9]{8}$' then
      new.phone := v;
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists users_phone_from_signup on public.users;
create trigger users_phone_from_signup
  before insert on public.users
  for each row execute function public.user_phone_from_signup();

-- Anyone who signed up after the app started asking, but before this ran:
-- their number is in the sign-up details already. Copy it across.
update public.users u
   set phone = au.raw_user_meta_data ->> 'phone'
  from auth.users au
 where au.id = u.id
   and u.phone is null
   and (au.raw_user_meta_data ->> 'phone') ~ '^\+254[1-9][0-9]{8}$';

-- Each person may change their own number, as they may their own name (0021).
grant update (phone) on public.users to authenticated;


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
