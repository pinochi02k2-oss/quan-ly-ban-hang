-- Phase 12, step 0 of 11.D (docs/phase-12/STEP_11D_PLAN.md §3; ADR-016 §3.1, 11.D-A3): a way of its own for the key rotation.
--
-- A rotation seals the ship-to of an order under another key. The address is the same, so the version of the order stays.
-- Every other change of the address comes with a new version, and a later migration of 11.D makes the database insist on it.
-- That one lets only this function through, by the setting below, which names the order for one statement. The function
-- comes one release earlier, so that the build before it still works on the new schema.
--
-- Until then it is an ordinary update of the caller (no SECURITY DEFINER: the caller's rights and row security apply).
-- It writes only where the row still holds the text that was read, so what an edit or an erasure stored meanwhile stays.
--
-- No table, column, policy or row changes. Disposable databases only (Phase 12 Q3).

CREATE FUNCTION orders_reseal_address(p_order uuid, p_was text, p_is text) RETURNS boolean LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE done boolean;
BEGIN
  PERFORM set_config('app.reseal_order', p_order::text, true);
  UPDATE public.orders SET ship_address_enc = p_is WHERE id = p_order AND ship_address_enc = p_was;
  done := FOUND;
  PERFORM set_config('app.reseal_order', '', true);
  RETURN done;
END $$;
REVOKE EXECUTE ON FUNCTION public.orders_reseal_address(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.orders_reseal_address(uuid, text, text) TO lsc_app;
