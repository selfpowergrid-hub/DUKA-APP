-- =====================================================================
-- Suppliers, purchases and supplier payments.
-- =====================================================================
-- Safe to re-run. No new enum values, so no a/b split: every new kind here
-- is a text column with a check constraint.
--
-- Scope expansion, recorded in docs/BACKLOG.md: the original brief listed
-- "suppliers or purchase orders" as out of scope. The owner asked for a
-- purchases report and supplier balances, and both need somewhere to hang.
--
-- Three facts, three tables:
--
--   suppliers           who the shop buys from
--   purchases           one delivery / invoice. Its LINES are ordinary
--                       `restock` stock_movements carrying purchase_id, so
--                       quantity and weighted-average cost are maintained by
--                       the existing apply_stock_movement() trigger exactly as
--                       for a single restock — there is no second stock path.
--   supplier_payments   money that left the shop for a supplier.
--
-- What a supplier is owed is derived, never stored:
--     balance = sum(purchases.total) - sum(supplier_payments.amount)
-- over ALL time. Like the customer debt ledger, it is never windowed: a
-- balance truncated to the sync window would silently forgive old debt.
--
-- THE DRAWER. Paying a supplier from the till makes the drawer lighter, and
-- until now nothing recorded why — a shortfall nobody can explain is the one
-- thing this app exists to prevent. A payment carries `paid_from` with the
-- same meaning as an expense: 'till_cash' lowers expected cash at Closing,
-- 'mpesa' lowers expected M-Pesa, 'other' (owner's pocket, bank) touches
-- neither.
--
-- And deliberately NOT an expense. Stock bought reaches profit through cost of
-- goods sold when it SELLS; booking the purchase as an expense too would count
-- the same shilling twice. Purchases and payments are therefore absent from the
-- profit and loss account by design.
--
-- Append-only, like every other money table here. No DELETE policy, no UPDATE
-- on purchases or payments. A wrong delivery is corrected the way stock always
-- is — an adjustment movement — and that is why a purchase cannot be edited:
-- its stock has already moved.
-- =====================================================================

-- ---------------------------------------------------------------------
-- suppliers
-- ---------------------------------------------------------------------
create table if not exists public.suppliers (
  id         uuid primary key,
  shop_id    uuid not null references public.shops (id) on delete restrict,
  name       text not null check (length(btrim(name)) between 1 and 80),
  phone      text,
  note       text,
  -- Soft delete. A supplier with history can never vanish, or every purchase
  -- that names them would point at nothing.
  is_active  boolean not null default true,
  created_at timestamptz not null,
  updated_at timestamptz not null
);
create index if not exists suppliers_shop_idx on public.suppliers (shop_id);

alter table public.suppliers enable row level security;
drop policy if exists suppliers_select on public.suppliers;
create policy suppliers_select on public.suppliers
  for select to authenticated using (shop_id = public.current_shop_id());
-- No insert/update policy: written only through sync_supplier(), which is
-- SECURITY DEFINER and checks the owner itself.

-- ---------------------------------------------------------------------
-- purchases — one delivery, one invoice
-- ---------------------------------------------------------------------
create table if not exists public.purchases (
  id            uuid primary key,
  shop_id       uuid not null references public.shops (id) on delete restrict,
  user_id       uuid not null references public.users (id) on delete restrict,
  -- Null for a cash purchase with no account — the wholesaler down the road,
  -- paid in full on the spot. Such a purchase must be fully paid; see
  -- sync_purchase, which enforces it.
  supplier_id   uuid references public.suppliers (id) on delete restrict,
  invoice_ref   text,
  total         numeric(12,2) not null check (total > 0),
  note          text,
  business_date date not null,
  created_at    timestamptz not null,
  synced_at     timestamptz not null default now()
);
create index if not exists purchases_day_idx on public.purchases (shop_id, business_date);
create index if not exists purchases_supplier_idx on public.purchases (shop_id, supplier_id);

alter table public.purchases enable row level security;
drop policy if exists purchases_select on public.purchases;
create policy purchases_select on public.purchases
  for select to authenticated using (shop_id = public.current_shop_id());

-- The lines. A restock that belongs to a purchase says so; nothing else may.
alter table public.stock_movements
  add column if not exists purchase_id uuid references public.purchases (id) on delete restrict;
create index if not exists stock_movements_purchase_idx
  on public.stock_movements (purchase_id) where purchase_id is not null;
alter table public.stock_movements drop constraint if exists movement_purchase_shape;
alter table public.stock_movements add constraint movement_purchase_shape
  check (purchase_id is null or reason = 'restock');

-- ---------------------------------------------------------------------
-- supplier_payments
-- ---------------------------------------------------------------------
create table if not exists public.supplier_payments (
  id            uuid primary key,
  shop_id       uuid not null references public.shops (id) on delete restrict,
  user_id       uuid not null references public.users (id) on delete restrict,
  supplier_id   uuid references public.suppliers (id) on delete restrict,
  -- Set when the money was handed over WITH a delivery. Null for a later
  -- payment against the running balance.
  purchase_id   uuid references public.purchases (id) on delete restrict,
  amount        numeric(12,2) not null check (amount > 0),
  paid_from     text not null check (paid_from in ('till_cash', 'mpesa', 'other')),
  note          text,
  business_date date not null,
  created_at    timestamptz not null,
  synced_at     timestamptz not null default now(),
  -- A payment has to be FOR something: a supplier's balance, or a delivery.
  constraint supplier_payment_target check (supplier_id is not null or purchase_id is not null)
);
create index if not exists supplier_payments_day_idx
  on public.supplier_payments (shop_id, business_date);
create index if not exists supplier_payments_supplier_idx
  on public.supplier_payments (shop_id, supplier_id);

alter table public.supplier_payments enable row level security;
drop policy if exists supplier_payments_select on public.supplier_payments;
create policy supplier_payments_select on public.supplier_payments
  for select to authenticated using (shop_id = public.current_shop_id());

grant select on public.suppliers, public.purchases, public.supplier_payments to authenticated;

-- =====================================================================
-- sync_supplier — create or edit. Last write wins on the descriptive fields,
-- guarded by updated_at so an old offline edit cannot overwrite a newer one.
-- =====================================================================
create or replace function public.sync_supplier(p_supplier jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id   uuid := (p_supplier ->> 'id')::uuid;
  v_shop uuid := public.current_shop_id();
begin
  if v_shop is null then
    raise exception 'no shop for current user';
  end if;
  if public.is_owner() is distinct from true then
    raise exception 'only an owner can manage suppliers';
  end if;

  insert into public.suppliers (id, shop_id, name, phone, note, is_active, created_at, updated_at)
  values (
    v_id, v_shop,
    btrim(p_supplier ->> 'name'),
    nullif(btrim(coalesce(p_supplier ->> 'phone', '')), ''),
    nullif(btrim(coalesce(p_supplier ->> 'note', '')), ''),
    coalesce((p_supplier ->> 'is_active')::boolean, true),
    (p_supplier ->> 'created_at')::timestamptz,
    (p_supplier ->> 'updated_at')::timestamptz
  )
  on conflict (id) do update
    set name       = excluded.name,
        phone      = excluded.phone,
        note       = excluded.note,
        is_active  = excluded.is_active,
        updated_at = excluded.updated_at
    -- The shop check matters: without it, a crafted id from another shop would
    -- let this SECURITY DEFINER function rename someone else's supplier.
    where public.suppliers.shop_id = v_shop
      and public.suppliers.updated_at <= excluded.updated_at;

  return v_id;
end;
$$;
grant execute on function public.sync_supplier(jsonb) to authenticated;

-- =====================================================================
-- sync_purchase — the delivery, its lines, and any money handed over with it,
-- in ONE transaction. Three separate writes would let a purchase land without
-- its stock (a balance with no goods) or the stock without its purchase (goods
-- nobody owes for). Idempotent: every row carries a client uuid and replays
-- are ON CONFLICT DO NOTHING.
-- =====================================================================
create or replace function public.sync_purchase(p_purchase jsonb, p_lines jsonb, p_payment jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id       uuid := (p_purchase ->> 'id')::uuid;
  v_shop     uuid := public.current_shop_id();
  v_supplier uuid := nullif(p_purchase ->> 'supplier_id', '')::uuid;
  v_total    numeric := (p_purchase ->> 'total')::numeric;
  v_lines    numeric;
  v_paid     numeric := coalesce(nullif(p_payment ->> 'amount', '')::numeric, 0);
  v_line     jsonb;
begin
  if v_shop is null then
    raise exception 'no shop for current user';
  end if;
  if public.is_owner() is distinct from true then
    raise exception 'only an owner can record a purchase';
  end if;
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'a purchase needs at least one line';
  end if;

  if v_supplier is not null and not exists (
    select 1 from public.suppliers where id = v_supplier and shop_id = v_shop
  ) then
    raise exception 'that supplier does not belong to this shop';
  end if;

  -- The invoice total IS the sum of its lines. Two independent figures would
  -- eventually disagree, and then the balance and the stock value would too.
  select coalesce(sum((l ->> 'total_cost')::numeric), 0) into v_lines
    from jsonb_array_elements(p_lines) l;
  if abs(v_lines - v_total) > 0.01 then
    raise exception 'purchase total % does not equal the sum of its lines %', v_total, v_lines;
  end if;

  if v_paid < 0 or v_paid > v_total + 0.01 then
    raise exception 'paid now must be between 0 and the purchase total';
  end if;
  -- With no supplier there is no account to owe on: it was paid in full.
  if v_supplier is null and abs(v_paid - v_total) > 0.01 then
    raise exception 'a purchase with no supplier must be paid in full';
  end if;

  insert into public.purchases (
    id, shop_id, user_id, supplier_id, invoice_ref, total, note, business_date, created_at
  )
  values (
    v_id, v_shop, auth.uid(), v_supplier,
    nullif(btrim(coalesce(p_purchase ->> 'invoice_ref', '')), ''),
    v_total,
    nullif(btrim(coalesce(p_purchase ->> 'note', '')), ''),
    (p_purchase ->> 'business_date')::date,
    (p_purchase ->> 'created_at')::timestamptz
  )
  on conflict (id) do nothing;

  for v_line in select * from jsonb_array_elements(p_lines) loop
    -- SECURITY DEFINER bypasses RLS, so a batch id is checked by hand: it must
    -- be this shop's batch OF THIS PRODUCT, or stock would land against
    -- another shop's expiry date.
    if nullif(v_line ->> 'batch_id', '') is not null and not exists (
      select 1 from public.product_batches b
       where b.id = (v_line ->> 'batch_id')::uuid
         and b.shop_id = v_shop
         and b.product_id = (v_line ->> 'product_id')::uuid
    ) then
      raise exception 'that batch does not belong to this product';
    end if;

    insert into public.stock_movements (
      id, shop_id, product_id, user_id, delta, reason,
      buying_price, total_cost, note, note_ref, batch_id, purchase_id, created_at
    )
    values (
      (v_line ->> 'id')::uuid,
      v_shop,
      (v_line ->> 'product_id')::uuid,
      auth.uid(),
      (v_line ->> 'delta')::numeric,
      'restock',
      nullif(v_line ->> 'buying_price', '')::numeric,
      nullif(v_line ->> 'total_cost', '')::numeric,
      nullif(btrim(coalesce(v_line ->> 'note', '')), ''),
      nullif(btrim(coalesce(p_purchase ->> 'invoice_ref', '')), ''),
      nullif(v_line ->> 'batch_id', '')::uuid,
      v_id,
      (p_purchase ->> 'created_at')::timestamptz
    )
    on conflict (id) do nothing;
    -- apply_stock_movement() raises if the product is not in this shop, so a
    -- line naming another shop's product aborts the whole purchase.
  end loop;

  if v_paid > 0 then
    insert into public.supplier_payments (
      id, shop_id, user_id, supplier_id, purchase_id, amount, paid_from,
      note, business_date, created_at
    )
    values (
      (p_payment ->> 'id')::uuid,
      v_shop, auth.uid(), v_supplier, v_id, v_paid,
      p_payment ->> 'paid_from',
      nullif(btrim(coalesce(p_payment ->> 'note', '')), ''),
      (p_purchase ->> 'business_date')::date,
      (p_purchase ->> 'created_at')::timestamptz
    )
    on conflict (id) do nothing;
  end if;

  return v_id;
end;
$$;
grant execute on function public.sync_purchase(jsonb, jsonb, jsonb) to authenticated;

-- =====================================================================
-- sync_supplier_payment — paying down a balance after the delivery.
-- =====================================================================
create or replace function public.sync_supplier_payment(p_payment jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id       uuid := (p_payment ->> 'id')::uuid;
  v_shop     uuid := public.current_shop_id();
  v_supplier uuid := nullif(p_payment ->> 'supplier_id', '')::uuid;
begin
  if v_shop is null then
    raise exception 'no shop for current user';
  end if;
  if public.is_owner() is distinct from true then
    raise exception 'only an owner can pay a supplier';
  end if;
  if v_supplier is null or not exists (
    select 1 from public.suppliers where id = v_supplier and shop_id = v_shop
  ) then
    raise exception 'that supplier does not belong to this shop';
  end if;

  insert into public.supplier_payments (
    id, shop_id, user_id, supplier_id, purchase_id, amount, paid_from,
    note, business_date, created_at
  )
  values (
    v_id, v_shop, auth.uid(), v_supplier, null,
    (p_payment ->> 'amount')::numeric,
    p_payment ->> 'paid_from',
    nullif(btrim(coalesce(p_payment ->> 'note', '')), ''),
    (p_payment ->> 'business_date')::date,
    (p_payment ->> 'created_at')::timestamptz
  )
  on conflict (id) do nothing;

  return v_id;
end;
$$;
grant execute on function public.sync_supplier_payment(jsonb) to authenticated;
