-- =====================================================================
-- 0019_confirm_staff_email.sql — invited staff prove their email first
-- =====================================================================
-- Safe to re-run. Run AFTER 0018, and only once Supabase can send email to
-- your staff (Authentication -> Emails -> SMTP settings: the built-in sender
-- only delivers to members of your Supabase team). Also check that
-- Authentication -> Sign In / Providers -> Email -> "Confirm email" is ON;
-- with it off Supabase confirms every address itself and this changes nothing.
--
-- Before: 0015 confirmed every sign-up automatically. An owner's own sign-up
-- still lands straight in the till — that stays. But it meant that whoever
-- signed up first with an invited address joined that shop as a cashier,
-- whether or not the address was theirs.
--
-- After: an invited address joins the shop only when the confirmation link
-- sent to that address is opened. Until then the account exists but belongs
-- to no shop, so it sees nothing and can do nothing. If the owner revokes the
-- invite before then, confirming later joins nothing.
-- =====================================================================

-- Puts a confirmed user into the shop that invited them. Internal: never
-- callable by a client (see the grants at the bottom).
create or replace function public.join_invited_shop(p_user_id uuid, p_email text, p_meta jsonb)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_invite public.pending_invites%rowtype;
begin
  if exists (select 1 from public.users where id = p_user_id) then
    return false;
  end if;

  select * into v_invite from public.pending_invites where email = lower(p_email);
  if not found then
    return false;
  end if;

  insert into public.users (id, shop_id, role, full_name, email)
  values (p_user_id, v_invite.shop_id, v_invite.role,
          coalesce(v_invite.full_name, p_meta ->> 'full_name'), lower(p_email));
  delete from public.pending_invites where email = v_invite.email;
  return true;
end;
$$;

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row       jsonb := to_jsonb(new);
  -- A database with no notion of confirmation (the test harness) counts as
  -- confirmed, which is how it behaved before this migration.
  v_confirmed boolean := not (v_row ? 'email_confirmed_at')
                         or (v_row ->> 'email_confirmed_at') is not null;
  v_shop_id   uuid;
begin
  if exists (select 1 from public.pending_invites where email = lower(new.email)) then
    if v_confirmed then
      perform public.join_invited_shop(new.id, new.email, new.raw_user_meta_data);
    end if;
    -- Unconfirmed: wait for handle_user_confirmed().
    return new;
  end if;

  -- Self-signup: this person is an owner, give them a shop.
  insert into public.shops (name)
  values (coalesce(nullif(btrim(new.raw_user_meta_data ->> 'shop_name'), ''), 'Duka'))
  returning id into v_shop_id;

  insert into public.users (id, shop_id, role, full_name, email)
  values (new.id, v_shop_id, 'owner', new.raw_user_meta_data ->> 'full_name', lower(new.email));

  perform public.seed_default_units(v_shop_id);
  return new;
end;
$$;

create or replace function public.handle_user_confirmed()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.join_invited_shop(new.id, new.email, new.raw_user_meta_data);
  return new;
end;
$$;

-- Only on a real Supabase database, where auth.users has the column.
do $$
begin
  if exists (
    select from information_schema.columns
     where table_schema = 'auth'
       and table_name = 'users'
       and column_name = 'email_confirmed_at'
  ) then
    execute $trg$
      create or replace function public.auto_confirm_user()
      returns trigger
      language plpgsql
      security definer
      set search_path = public
      as $fn$
      begin
        -- Owners still sign up in one step. An invited address does not get
        -- confirmed here: it has to be proven by its owner.
        if not exists (select 1 from public.pending_invites where email = lower(new.email)) then
          new.email_confirmed_at := coalesce(new.email_confirmed_at, now());
        end if;
        return new;
      end;
      $fn$;

      drop trigger if exists on_auth_user_before_insert on auth.users;
      create trigger on_auth_user_before_insert
        before insert on auth.users
        for each row execute function public.auto_confirm_user();

      drop trigger if exists on_auth_user_confirmed on auth.users;
      create trigger on_auth_user_confirmed
        after update on auth.users
        for each row
        when (old.email_confirmed_at is null and new.email_confirmed_at is not null)
        execute function public.handle_user_confirmed();
    $trg$;
  end if;
end $$;

-- None of these is for clients.
revoke execute on function public.join_invited_shop(uuid, text, jsonb) from public, anon, authenticated;
revoke execute on function public.handle_new_user()                    from public, anon, authenticated;
revoke execute on function public.handle_user_confirmed()              from public, anon, authenticated;
do $$
begin
  if exists (select 1 from pg_proc
              where proname = 'auto_confirm_user'
                and pronamespace = 'public'::regnamespace) then
    execute 'revoke execute on function public.auto_confirm_user() from public, anon, authenticated';
  end if;
end $$;
