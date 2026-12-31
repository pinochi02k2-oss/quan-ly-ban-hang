-- Phase 12, part 2 of 11.F (docs/phase-12/STEP_11F2_PLAN.md; ADR-016 §2 and §3.3, T-11): a buyer orders more in a livestream after their
-- order there was sent, or was cancelled. That order takes no goods any more, so a person opens one more order for them.
--
-- later_orders is the record of this exception: which order was opened, beside which one, from which review item, by whom and when. It is
-- written once, together with the order. The reason is the note of the review item: an erasure of the buyer empties it there, and nothing
-- in a record ever changes.
--
-- No existing row changes. Disposable databases only (Phase 12 Q3).

CREATE TABLE later_orders (
  tenant_id                 uuid NOT NULL REFERENCES tenants (id),
  id                        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id                  uuid NOT NULL,
  -- The first order of the buyer in this livestream, for a third one too, and what it was when this order was opened.
  original_order_id         uuid NOT NULL,
  original_content_version  int NOT NULL,
  original_was              text NOT NULL CHECK (original_was IN ('SUBMITTED', 'CANCELLED')),
  -- 2 for the second order of the buyer in this livestream, and so on. The highest number is the newest order.
  no                        int NOT NULL CHECK (no >= 2),
  livestream_id             uuid NOT NULL,
  review_item_id            uuid NOT NULL,
  created_by                uuid NOT NULL REFERENCES users (id),
  created_at                timestamptz NOT NULL DEFAULT clock_timestamp(),

  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, order_id),
  UNIQUE (tenant_id, original_order_id, no),
  UNIQUE (tenant_id, review_item_id),
  CHECK (order_id <> original_order_id),
  FOREIGN KEY (tenant_id, order_id) REFERENCES orders (tenant_id, id),
  FOREIGN KEY (tenant_id, original_order_id) REFERENCES orders (tenant_id, id),
  FOREIGN KEY (tenant_id, livestream_id) REFERENCES livestreams (tenant_id, id),
  FOREIGN KEY (tenant_id, review_item_id) REFERENCES review_queue_items (tenant_id, id)
);

CREATE FUNCTION later_orders_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.created_by IS DISTINCT FROM public.app_current_user() THEN
    RAISE EXCEPTION 'T-11: a later order is opened by the acting user' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  -- The reason is the note of the review item, so an erasure of this buyer has to reach it. A comment that waits may name no customer yet:
  -- then its buyer is the one with the platform account that wrote it (compared as in an erasure).
  IF NOT EXISTS (
       SELECT 1 FROM public.orders n
         JOIN public.orders o ON o.tenant_id = n.tenant_id AND o.customer_id = n.customer_id AND o.livestream_id = n.livestream_id
         JOIN public.live_comments c ON c.tenant_id = n.tenant_id AND c.livestream_id = n.livestream_id
         JOIN public.review_queue_items r ON r.tenant_id = c.tenant_id AND r.comment_id = c.id
        WHERE n.tenant_id = NEW.tenant_id AND n.id = NEW.order_id AND n.livestream_id = NEW.livestream_id
          AND o.id = NEW.original_order_id AND r.id = NEW.review_item_id
          AND n.customer_id = coalesce(c.customer_id, (
                SELECT i.customer_id FROM public.customer_identities i
                 WHERE i.tenant_id = c.tenant_id AND i.platform_user_id = c.author_platform_id
                   AND i.platform = CASE c.platform WHEN 'TIKTOK_SHOP' THEN 'TIKTOK' ELSE c.platform END))) THEN
    RAISE EXCEPTION 'T-11: both orders and the review item are of one buyer and one livestream' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NOT EXISTS (
       SELECT 1 FROM public.orders n
         JOIN public.orders o ON o.tenant_id = n.tenant_id
        WHERE n.tenant_id = NEW.tenant_id AND n.id = NEW.order_id AND n.source = 'REVIEW' AND n.source_ref = 'review:' || NEW.review_item_id
          AND o.id = NEW.original_order_id AND o.source <> 'REVIEW') THEN
    RAISE EXCEPTION 'T-11: the new order was made for this review item, and the original for none' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NOT EXISTS (
       SELECT 1 FROM public.orders o
        WHERE o.tenant_id = NEW.tenant_id AND o.id = NEW.original_order_id
          AND o.content_version = NEW.original_content_version AND (o.status = 'CANCELLED') = (NEW.original_was = 'CANCELLED')) THEN
    RAISE EXCEPTION 'T-11: the record says of the original what that is now' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
REVOKE EXECUTE ON FUNCTION public.later_orders_guard() FROM PUBLIC;
CREATE TRIGGER later_orders_guard BEFORE INSERT ON later_orders FOR EACH ROW EXECUTE FUNCTION later_orders_guard();
CREATE TRIGGER later_orders_append_only BEFORE UPDATE OR DELETE ON later_orders FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER later_orders_no_truncate BEFORE TRUNCATE ON later_orders FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();

ALTER TABLE later_orders ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON later_orders TO lsc_app
  USING (tenant_id = app_current_tenant())
  WITH CHECK (tenant_id = app_current_tenant());
GRANT SELECT, INSERT ON later_orders TO lsc_app;
