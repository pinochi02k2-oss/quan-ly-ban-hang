-- 0053: the permission to report a late carrier success (Phase 11 step 12c; ADR-016 amendment of 2026-12-12, H-1;
-- docs/phase-11/HOLD_DESIGN_12A.md §4 and §8a).
--
-- Reporting opens the durable order hold (12b). It is NOT a dedicated permission: it is held by the ordinary roles
-- shop_owner and shop_manager, because the person who notices a second waybill is usually not the carrier-duty holder.
-- The hold is resolved only by the dedicated resolver (shipments.reconciliation.resolve, 12d), who may not be the person
-- who opened it (H-3).

INSERT INTO permissions (code, description, is_privileged) VALUES
  ('shipments.reconciliation.report_late_success', 'Report a carrier waybill created for an order that LSC had already submitted (opens the order hold)', true);

INSERT INTO system_role_template_permissions (role_code, permission_code) VALUES
  ('shop_owner',   'shipments.reconciliation.report_late_success'),
  ('shop_manager', 'shipments.reconciliation.report_late_success');

-- Existing tenants: their shop_owner and shop_manager roles. New tenants get the permission from the templates.
INSERT INTO role_permissions (tenant_id, role_id, permission_code)
SELECT ro.tenant_id, ro.id, 'shipments.reconciliation.report_late_success'
  FROM roles ro
 WHERE ro.is_system AND ro.code IN ('shop_owner', 'shop_manager')
ON CONFLICT DO NOTHING;
