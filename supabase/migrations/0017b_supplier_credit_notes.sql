-- =====================================================================
-- Supplier credit notes and returns, part B.
-- =====================================================================
-- Run AFTER 0017a, as a separate statement. Safe to re-run.
--
-- A credit note is the supplier agreeing the shop owes less — for goods sent
-- back (expired, damaged, wrong item), for goods invoiced but never delivered,
-- or for an overcharge. Two things can happen with it, and both are recorded:
--
--   THE STOCK. Goods going back leave as `supplier_return` movements carrying
--   supplier_credit_id. Under weighted-average cost, taking stock out leaves the
--   average untouched (apply_stock_movement's else-branch), so no trigger change
--   is needed. An overcharge credit moves no stock at all.
--
--   THE MONEY. `settled_as` says how the supplier made good:
--     'account'           taken off what the shop owes — the usual case
--     'till_cash','mpesa' the supplier handed money back. The balance is
--                         untouched (they paid, they did not credit), and the
--                         drawer / M-Pesa is HEAVIER at Closing by exactly this
--     'other'             money back to the owner's pocket or bank: neither
--
-- So what a supplier is owed is now
--     purchases - payments - credits settled on account
-- and can go below zero: the supplier owes the shop, to be used on the next
-- delivery.
--
-- Append-only, like every money table here. A wrong credit note is not edited;
-- the stock is corrected with an adjustment, exactly like a wrong delivery.
-- =====================================================================

create table if not exists public.supplier_credits (
  id            uuid primary key,
  shop_id       uuid not null references public.shops (id) on delete restrict,
  user_id       uuid not null references public.users (id) on delete restrict,
  supplier_id   uuid not null references public.suppliers (id) on delete restrict,
  -- The delivery this credit is against, when there is one. Optional: a
  -- supplier often credits a carton bought months and several invoices ago.
  purchase_id   uuid references public.purchases (id) on delete restrict,
  credit_ref    text,
  reason        text not null check (reason in (
                  'expired', 'damaged', 'wrong_item', 'short_delivery', 'overcharged', 'other'
                )),
  amount        numeric(12,2) not null check (amount > 0),
  settled_as    text not null check (settled_as in ('account', 'till_cash', 'mpesa', 'other')),
  note          text,
  business_date date not null,
  created_at    timestamptz not null,
  synced_at     timestamptz not null default now()
);
create index if not exists supplier_credits_day_idx on public.supplier_credits (shop_id, business_date);
create index if not exists supplier_credits_supplier_idx on public.supplier_credits (shop_id, supplier_id);

alter table public.supplier_credits enable row level security;
drop policy if exists supplier_credits_select on public.supplier_credits;
create policy supplier_credits_select on public.supplier_credits
  for select to authenticated using (shop_id = public.current_shop_id());
grant select on public.supplier_credits to authenticated;

-- The goods that went back name their credit note.
alter table public.stock_movements
  add column if not exists supplier_credit_id uuid references public.supplier_credits (id) on delete restrict;
create index if not exists stock_movements_supplier_credit_idx
  on public.stock_movements (supplier_credit_id) where supplier_credit_id is not null;

-- Movement shapes, now with supplier_return: always out, never a sale, and
-- never without the credit note that explains it.
alter table public.stock_movements drop constraint if exists movement_reason_shape;
alter table public.stock_movements add constraint movement_reason_shape check (
  (reason = 'sale'            and delta < 0 and sale_id is not null) or
  (reason = 'restock'         and delta > 0 and sale_id is null)     or
  (reason = 'opening'         and delta > 0 and sale_id is null)     or
  (reason = 'return'          and delta > 0 and sale_id is not null) or
  (reason = 'damage'          and delta < 0)                         or
  (reason = 'loss'            and delta < 0 and sale_id is null)     or
  (reason = 'supplier_return' and delta < 0 and sale_id is null and supplier_credit_id is not null) or
  -- a recount can go either way; that is the whole point of a recount
  (reason = 'adjustment'      and sale_id is null)
);
alter table public.stock_movements drop constraint if exists movement_supplier_credit_shape;
alter table public.stock_movements add constraint movement_supplier_credit_shape
  check (supplier_credit_id is null or reason = 'supplier_return');

-- =====================================================================
-- sync_supplier_credit — the credit note and the goods that went back, in ONE
-- transaction: a credit without its stock movement leaves goods on the shelf
-- the shop no longer has; the stock without its credit is goods that vanished.
-- Idempotent: client uuids, ON CONFLICT DO NOTHING.
-- =====================================================================
create or replace function public.sync_supplier_credit(p_credit jsonb, p_lines jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id       uuid := (p_credit ->> 'id')::uuid;
  v_shop     uuid := public.current_shop_id();
  v_supplier uuid := nullif(p_credit ->> 'supplier_id', '')::uuid;
  v_purchase uuid := nullif(p_credit ->> 'purchase_id', '')::uuid;
  v_reason   text := p_credit ->> 'reason';
  v_count    int  := coalesce(jsonb_array_length(coalesce(p_lines, '[]'::jsonb)), 0);
  v_line     jsonb;
begin
  if v_shop is null then
    raise exception 'no shop for current user';
  end if;
  if public.is_owner() is distinct from true then
    raise exception 'only an owner can record a supplier credit';
  end if;
  if v_supplier is null or not exists (
    select 1 from public.suppliers where id = v_supplier and shop_id = v_shop
  ) then
    raise exception 'that supplier does not belong to this shop';
  end if;
  if v_purchase is not null and not exists (
    select 1 from public.purchases
     where id = v_purchase and shop_id = v_shop and supplier_id = v_supplier
  ) then
    raise exception 'that delivery is not from this supplier';
  end if;

  -- Goods-going-back reasons need goods; an overcharge must not move stock.
  if v_reason in ('expired', 'damaged', 'wrong_item', 'short_delivery') and v_count = 0 then
    raise exception 'a return needs at least one item going back';
  end if;
  if v_reason = 'overcharged' and v_count > 0 then
    raise exception 'an overcharge credit does not move stock';
  end if;

  insert into public.supplier_credits (
    id, shop_id, user_id, supplier_id, purchase_id, credit_ref, reason,
    amount, settled_as, note, business_date, created_at
  )
  values (
    v_id, v_shop, auth.uid(), v_supplier, v_purchase,
    nullif(btrim(coalesce(p_credit ->> 'credit_ref', '')), ''),
    v_reason,
    (p_credit ->> 'amount')::numeric,
    p_credit ->> 'settled_as',
    nullif(btrim(coalesce(p_credit ->> 'note', '')), ''),
    (p_credit ->> 'business_date')::date,
    (p_credit ->> 'created_at')::timestamptz
  )
  on conflict (id) do nothing;

  for v_line in select * from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) loop
    -- SECURITY DEFINER bypasses RLS: the batch is checked by hand.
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
      buying_price, total_cost, note, note_ref, batch_id, supplier_credit_id, created_at
    )
    values (
      (v_line ->> 'id')::uuid,
      v_shop,
      (v_line ->> 'product_id')::uuid,
      auth.uid(),
      (v_line ->> 'delta')::numeric,
      'supplier_return',
      nullif(v_line ->> 'buying_price', '')::numeric,
      nullif(v_line ->> 'total_cost', '')::numeric,
      null,
      nullif(btrim(coalesce(p_credit ->> 'credit_ref', '')), ''),
      nullif(v_line ->> 'batch_id', '')::uuid,
      v_id,
      (p_credit ->> 'created_at')::timestamptz
    )
    on conflict (id) do nothing;
    -- apply_stock_movement() raises for another shop's product, aborting all.
  end loop;

  return v_id;
end;
$$;
grant execute on function public.sync_supplier_credit(jsonb, jsonb) to authenticated;
