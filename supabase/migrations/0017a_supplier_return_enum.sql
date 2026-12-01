-- =====================================================================
-- Supplier returns, part A — the new movement reason.
-- =====================================================================
-- Run this ON ITS OWN, then run 0017b. A new enum value cannot be used in the
-- same transaction that adds it, and 0017b's check constraint uses it.
-- Safe to re-run.
--
-- `supplier_return` is stock leaving the shop BACK to a supplier — expired
-- goods, a damaged carton, a short delivery recorded in full. It is not
-- `return` (a customer bringing goods back, stock IN) and not `damage` or
-- `loss` (stock gone with nothing in exchange): the supplier credits it.
-- =====================================================================

alter type public.movement_reason add value if not exists 'supplier_return';
