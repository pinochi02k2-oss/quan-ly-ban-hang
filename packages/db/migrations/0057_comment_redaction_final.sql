-- Phase 12, repair of 10.5 (0037): what an erasure and the retention run left behind (STEP_ERASURE_GAPS_PLAN.md).
--
-- 1. The texts of comment edits can be redacted, once. Until now the application could only read and insert there. Its
--    other columns stay as they were written, and it still cannot delete.
-- 2. A redacted comment stays redacted: text, author name, author id and parse result no longer change once
--    redacted_at is set. The older trigger live_comments_redaction (0037) protects redacted_at itself. Comments that
--    are not redacted can still be edited.
-- 3. A retention run also logs the expired idempotency keys it deletes.
--
-- Both triggers call redaction_once() (0037, search path pinned in 0040), so there is no new function or privilege on
-- one. No table, policy or row changes, and there is NO BACK-FILL: comments redacted before this migration keep their
-- author id, parse result and edit texts. No deployed database has any. A database that does must clean them BEFORE
-- live_comments_redacted_final exists, because that trigger then refuses it,
-- and must close redacted comments still PENDING or NEEDS_REVIEW, or processing them fails. Disposable databases only
-- (Phase 12 Q3).

ALTER TABLE live_comment_edits ADD COLUMN redacted_at timestamptz;
CREATE TRIGGER live_comment_edits_redaction BEFORE UPDATE ON live_comment_edits FOR EACH ROW EXECUTE FUNCTION redaction_once('previous_text', 'new_text');
GRANT UPDATE (previous_text, new_text, redacted_at) ON live_comment_edits TO lsc_app;

CREATE TRIGGER live_comments_redacted_final BEFORE UPDATE ON live_comments FOR EACH ROW WHEN (OLD.redacted_at IS NOT NULL)
  EXECUTE FUNCTION redaction_once('raw_text', 'author_name', 'author_platform_id', 'parse_result');

ALTER TABLE data_retention_records DROP CONSTRAINT data_retention_records_category_check;
ALTER TABLE data_retention_records ADD CONSTRAINT data_retention_records_category_check CHECK (category IN ('LIVE_COMMENT_TEXT', 'WEBHOOK_PAYLOAD', 'MESSAGE_BODY', 'IDEMPOTENCY_KEY'));
