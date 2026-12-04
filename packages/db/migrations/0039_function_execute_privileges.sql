-- Function EXECUTE privileges (RLS-11, RLS-12).
-- 0005 tried to remove PUBLIC's default EXECUTE with "ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ...",
-- which has no effect: a per-schema default privilege can only add to the global default. This revokes
-- PUBLIC's EXECUTE on the 30 functions that still have it, including the SECURITY DEFINER metering and
-- plan-limit functions of 0036. Trigger functions matter too: with EXECUTE, lsc_app could attach one to a
-- temporary table.
-- It does NOT change default privileges: a later migration that creates a function must revoke PUBLIC itself.
-- Direct grants to lsc_app are unaffected; triggers keep firing, because EXECUTE on a trigger function is
-- checked when the trigger is created.

REVOKE EXECUTE ON FUNCTION
  public.auth_operator_access(uuid, uuid, uuid),
  public.ops_operator_shops(),
  public.ops_shop_summaries(),
  public.forbid_simulated_in_production(),
  public.payment_transactions_guard(),
  public.payment_transactions_refund_cap(),
  public.automation_policies_guard(),
  public.order_export_versions_guard(),
  public.order_approval_requests_guard(),
  public.approval_decisions_guard(),
  public.notifications_guard(),
  public.carrier_batch_results_guard(),
  public.shipment_transition_allowed(text, text),
  public.shipments_guard(),
  public.ai_review_items_guard(),
  public.message_templates_guard(),
  public.messages_guard(),
  public.shipment_followups_guard(),
  public.followup_attempts_only_while_active(),
  public.tenants_default_subscription(),
  public.usage_record(uuid, text, text),
  public.usage_meter_order(),
  public.usage_meter_message(),
  public.usage_meter_ai(),
  public.plan_limit(uuid, text),
  public.plan_limit_seats(),
  public.plan_limit_channels(),
  public.redaction_once(),
  public.customers_erasure_final(),
  public.tenant_data_keys_guard()
FROM PUBLIC;

-- shipments_guard is SECURITY INVOKER and calls this as lsc_app.
GRANT EXECUTE ON FUNCTION public.shipment_transition_allowed(text, text) TO lsc_app;
