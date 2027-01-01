-- Phase 12, step 3 of 11.D (docs/phase-12/STEP_11D_PLAN.md §3; ADR-016 §3.1, R-02, O-02, O-04, 11.D-A1 to A4): the database counts
-- how often the content of an order has changed.
--
-- An approval is for the content that the approver saw. Until now a snapshot kept `orders.version`, which every change raises, a
-- change of status too. `content_version` goes up only when something changes that a snapshot freezes: the ship-to, the shipping
-- fee, the discount, the notes, a line, or that the order is cancelled. So an approval can confirm its orders without making itself
-- out of date (step 4).
--
-- 1. The trigger on `orders` counts, once for each transaction, and only together with a higher `version`. A change of content that
--    leaves `version` as it was is refused. The one exception is `orders_reseal_address` (0061), which stores the same address
--    sealed with another key; it says so in a setting that names the order for one statement.
-- 2. The trigger on `order_items` locks the order of the line and never waits for it: an order that somebody else holds gives 55P03
--    at once. A line whose content changes keeps the number of the transaction.
-- 3. At the commit, a changed line needs an order that was counted in the same transaction.
--
-- No trigger writes to `orders`: a second update of a row in one transaction makes PostgreSQL check its foreign keys again, which
-- locks the livestream, and that ended in a deadlock (docs/phase-12/STEP_11D_PROOF.md §2.1, F-1).
--
-- The application can set none of the three new columns. It also loses the right to change what no path of it changes, for example the
-- customer of an order or the price of a line.
--
-- Every order starts with `content_version = version`, so every waiting snapshot still fits its order. The API and the worker are
-- stopped for this migration: the build before works on the new schema, but not beside the new one (DEPLOYMENT_AND_OPERATIONS.md
-- §3, point 6). Disposable databases only (Phase 12 Q3).

ALTER TABLE orders ADD COLUMN content_version int, ADD COLUMN content_tx xid8;
UPDATE orders SET content_version = version;
ALTER TABLE orders ALTER COLUMN content_version SET NOT NULL, ADD CONSTRAINT orders_content_version_check CHECK (content_version >= 1);
ALTER TABLE order_items ADD COLUMN content_tx xid8;

REVOKE UPDATE ON orders, order_items FROM lsc_app;
GRANT UPDATE (status, cancel_reason, cancelled_at, ship_address_id, ship_address_enc, ship_province_code, ship_ward_code, ship_phone_hmac, shipping_fee, order_discount, notes, version, updated_at) ON orders TO lsc_app;
GRANT UPDATE (quantity, line_discount, status, updated_at) ON order_items TO lsc_app;

CREATE FUNCTION orders_content_version() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  tx xid8 := pg_current_xact_id();
  plain boolean;  -- a content column other than the sealed address has changed
  sealed boolean; -- the sealed address has changed
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.content_version := NEW.version;
    NEW.content_tx := tx; -- so its lines need no higher version in the transaction that creates it
    RETURN NEW;
  END IF;
  IF NEW.version < OLD.version THEN
    RAISE EXCEPTION 'the version of an order never goes down' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  NEW.content_version := OLD.content_version;
  NEW.content_tx := OLD.content_tx;
  plain := (NEW.ship_address_id, NEW.ship_province_code, NEW.ship_ward_code, NEW.ship_phone_hmac, NEW.shipping_fee, NEW.order_discount, NEW.notes)
      IS DISTINCT FROM (OLD.ship_address_id, OLD.ship_province_code, OLD.ship_ward_code, OLD.ship_phone_hmac, OLD.shipping_fee, OLD.order_discount, OLD.notes)
    OR (NEW.status = 'CANCELLED') IS DISTINCT FROM (OLD.status = 'CANCELLED');
  sealed := NEW.ship_address_enc IS DISTINCT FROM OLD.ship_address_enc;
  -- The same address under another key (orders_reseal_address) is no change of content.
  IF sealed AND NOT plain AND NEW.version = OLD.version AND coalesce(current_setting('app.reseal_order', true), '') = OLD.id::text
     AND NEW.ship_address_enc LIKE 'v2.%'
     AND (OLD.ship_address_enc NOT LIKE 'v2.%' OR split_part(NEW.ship_address_enc, '.', 2) <> split_part(OLD.ship_address_enc, '.', 2)) THEN
    RETURN NEW;
  END IF;
  IF (plain OR sealed) AND NEW.version = OLD.version THEN
    RAISE EXCEPTION 'the content of an order changes only together with its version' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.content_tx IS DISTINCT FROM tx
     AND (plain OR sealed OR (NEW.version > OLD.version
       AND EXISTS (SELECT 1 FROM public.order_items i WHERE i.tenant_id = OLD.tenant_id AND i.order_id = OLD.id AND i.content_tx = tx))) THEN
    NEW.content_version := OLD.content_version + 1;
    NEW.content_tx := tx;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER orders_content_version BEFORE INSERT OR UPDATE ON orders FOR EACH ROW EXECUTE FUNCTION orders_content_version();

CREATE FUNCTION order_items_content() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.tenant_id, NEW.order_id) IS DISTINCT FROM (OLD.tenant_id, OLD.order_id) THEN
    RAISE EXCEPTION 'a line never moves to another order' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  PERFORM 1 FROM public.orders WHERE tenant_id = NEW.tenant_id AND id = NEW.order_id FOR UPDATE NOWAIT;
  IF TG_OP = 'UPDATE' AND (NEW.variant_id, NEW.sku, NEW.product_name, NEW.quantity, NEW.unit_price, NEW.line_discount, NEW.status)
     IS NOT DISTINCT FROM (OLD.variant_id, OLD.sku, OLD.product_name, OLD.quantity, OLD.unit_price, OLD.line_discount, OLD.status) THEN
    NEW.content_tx := OLD.content_tx;
  ELSE
    NEW.content_tx := pg_current_xact_id();
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER order_items_content BEFORE INSERT OR UPDATE ON order_items FOR EACH ROW EXECUTE FUNCTION order_items_content();

-- An order that cannot be read at the commit is refused as well, for example because the setting of the shop was changed before it.
CREATE FUNCTION order_items_counted() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE counted boolean;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.content_tx IS NOT DISTINCT FROM OLD.content_tx THEN
    RETURN NULL;
  END IF;
  SELECT o.content_tx = NEW.content_tx INTO counted FROM public.orders o WHERE o.tenant_id = NEW.tenant_id AND o.id = NEW.order_id;
  IF counted IS NOT TRUE THEN
    RAISE EXCEPTION 'the lines of an order changed without its version' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER order_items_counted AFTER INSERT OR UPDATE ON order_items DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION order_items_counted();

REVOKE EXECUTE ON FUNCTION public.orders_content_version(), public.order_items_content(), public.order_items_counted() FROM PUBLIC;
