-- =====================================================================
-- Create (or reset) a login for the provider's admin dashboard (/admin)
-- =====================================================================
-- Paste into the Supabase SQL editor, put the email and password in the two
-- lines marked ← EDIT, and run. Needs migration 0023 (and 0024).
--
-- The account it makes:
--   * signs in at /admin/login — NOT the shop's till;
--   * belongs to NO shop (the sign-up triggers are switched off for this one
--     insert, or they would make it the owner of a new, empty shop);
--   * is on public.platform_admins, so the admin functions answer it.
-- Run it again with a new password to reset that password.
--
-- The real email and password never belong in this file or in the
-- repository: type them in the SQL editor only. Afterwards, change the
-- password from the dashboard (Settings → Change your admin password).
-- =====================================================================

set session_replication_role = replica;   -- sign-up triggers off: no shop for this account

do $$
declare
  v_email    text := lower('ADMIN-EMAIL');      -- ← EDIT
  v_password text := 'ADMIN-PASSWORD';          -- ← EDIT
  v_id       uuid;
begin
  -- Run as it stands, this would create an admin whose login is the two
  -- placeholders below — words written in this repository. Refuse.
  if v_email = 'admin-email' or v_password = 'ADMIN-PASSWORD' then
    raise exception 'Edit the two lines marked ← EDIT (email and password) before running this.';
  end if;

  select id into v_id from auth.users where lower(email) = v_email;

  if v_id is null then
    v_id := gen_random_uuid();
    insert into auth.users (
      instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
      raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
      confirmation_token, recovery_token, email_change_token_new, email_change,
      email_change_token_current, phone_change, phone_change_token, reauthentication_token
    )
    values (
      '00000000-0000-0000-0000-000000000000', v_id, 'authenticated', 'authenticated', v_email,
      extensions.crypt(v_password, extensions.gen_salt('bf')), now(),
      '{"provider":"email","providers":["email"]}', '{"full_name":"Duka Lite admin"}', now(), now(),
      '', '', '', '', '', '', '', ''
    );
    insert into auth.identities (provider_id, user_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
    values (v_id::text, v_id,
            jsonb_build_object('sub', v_id::text, 'email', v_email, 'email_verified', true),
            'email', now(), now(), now());
  else
    update auth.users
       set encrypted_password = extensions.crypt(v_password, extensions.gen_salt('bf')),
           email_confirmed_at = coalesce(email_confirmed_at, now()),
           updated_at         = now()
     where id = v_id;
  end if;

  insert into public.platform_admins (user_id, note)
  values (v_id, 'Duka Lite admin dashboard')
  on conflict do nothing;

  raise notice 'Admin account ready: %', v_email;
end $$;

set session_replication_role = origin;    -- triggers back on

-- Check: should show the email with is_admin = true and no shop.
select au.email,
       (pa.user_id is not null) as is_admin,
       (u.id is not null)       as has_a_shop
  from auth.users au
  left join public.platform_admins pa on pa.user_id = au.id
  left join public.users u on u.id = au.id
 where pa.user_id is not null;
