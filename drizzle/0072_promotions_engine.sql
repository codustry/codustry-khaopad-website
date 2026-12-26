-- Promotions v2 engine at checkout: several discounts per order, gift
-- lines, and the shipping part of the discount made explicit.

-- Gift lines (gift_with_purchase / free_gift): a cart or order line
-- added by a promotion. It keeps its list price and carries a 100%
-- allocation, so it nets to 0 and still holds stock.
ALTER TABLE shop_cart_items ADD COLUMN is_gift integer NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE shop_cart_items ADD COLUMN gift_discount_id text;
--> statement-breakpoint
ALTER TABLE shop_order_items ADD COLUMN is_gift integer NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE shop_order_items ADD COLUMN gift_discount_id text;
--> statement-breakpoint
-- Gift promotions the shopper removed from this cart: never re-added.
ALTER TABLE shop_carts ADD COLUMN declined_gifts_json text;
--> statement-breakpoint
-- Part of discount_satang paid against shipping (free shipping).
ALTER TABLE shop_orders ADD COLUMN shipping_discount_satang integer NOT NULL DEFAULT 0;
--> statement-breakpoint
-- One row per discount applied to an order, in application order
-- (product, order, shipping). shop_orders.discount_id stays the primary
-- one (the first typed code, else the largest).
CREATE TABLE shop_order_discounts (
  id text PRIMARY KEY NOT NULL,
  order_id text NOT NULL REFERENCES shop_orders(id) ON DELETE CASCADE,
  discount_id text NOT NULL,
  redeem_code_id text,
  code text NOT NULL,
  title text,
  type text NOT NULL,
  discount_class text NOT NULL,
  method text NOT NULL,
  value_json text,
  amount_satang integer NOT NULL,
  shipping_satang integer NOT NULL DEFAULT 0,
  position integer NOT NULL,
  created_at text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX shop_order_discounts_order_discount_idx ON shop_order_discounts (order_id, discount_id);
--> statement-breakpoint
-- Per line, per discount: Σ over a line = its discount_allocated_satang.
CREATE TABLE shop_order_item_discounts (
  order_item_id text NOT NULL REFERENCES shop_order_items(id) ON DELETE CASCADE,
  order_discount_id text NOT NULL REFERENCES shop_order_discounts(id) ON DELETE CASCADE,
  amount_satang integer NOT NULL,
  PRIMARY KEY (order_item_id, order_discount_id)
);
--> statement-breakpoint
CREATE INDEX shop_order_item_discounts_discount_idx ON shop_order_item_discounts (order_discount_id);
--> statement-breakpoint
-- Backfill: on an order written before this, the discount the lines
-- don't carry is the shipping part (a free-shipping code), so contract
-- invariant 3 (Σ line allocations + shipping part = discount) holds for
-- old orders too.
UPDATE shop_orders
SET shipping_discount_satang = MAX(0, discount_satang - COALESCE(
  (SELECT SUM(i.discount_allocated_satang) FROM shop_order_items i WHERE i.order_id = shop_orders.id), 0))
WHERE discount_satang > 0;
