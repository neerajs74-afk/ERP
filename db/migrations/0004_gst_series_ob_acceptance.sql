-- =====================================================================
-- ERP Phase 0  0004  (v0.1, 2026-12-19) — decisions of Neeraj, 19 Dec 2026
--  1. GST document series per GSTIN, format chosen by the organisation:
--     with separators (INV/2627/0001), without (INV26270001) or number only.
--     Every number a GSTIN issues in a financial year is unique: within one
--     GSTIN and year no series prefix may equal or start another, and a
--     number-only series must be the GSTIN's only series that year.
--     The full printed number is what GSTR-1 and the IRP carry (CA confirmed).
--  2. Opening balances: the legacy system is independent of this platform.
--     Uploaded data waits as staged documents; the user either accepts it
--     (guided by checks, differences acknowledged) or deletes it to reload.
--     Acceptance posts and locks; corrections afterwards use OC documents.
-- =====================================================================
BEGIN;
SET search_path = erp, public;

-- ------------------------------------------------------------------ 1. GST series
CREATE TABLE gst_doc_kind (
  code  varchar(4) PRIMARY KEY,
  name  text NOT NULL
);
INSERT INTO gst_doc_kind VALUES
 ('INV', 'Tax invoice'), ('BOS', 'Bill of supply'), ('CRN', 'Credit note'), ('DBN', 'Debit note'),
 ('RCV', 'Receipt voucher'), ('RFV', 'Refund voucher'), ('PAV', 'Payment voucher'), ('DLC', 'Delivery challan');

CREATE TABLE gst_series (
  series_id    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL,
  le_id        uuid NOT NULL,
  bplace_id    uuid NOT NULL,
  fiscal_year  smallint NOT NULL,
  doc_kind     varchar(4) NOT NULL REFERENCES gst_doc_kind,
  prefix       text NOT NULL DEFAULT '' CHECK (prefix ~ '^[A-Za-z0-9/-]*$'),
  seq_width    smallint NOT NULL CHECK (seq_width BETWEEN 1 AND 16),
  next_value   bigint NOT NULL DEFAULT 1 CHECK (next_value > 0),
  active       boolean NOT NULL DEFAULT true,
  created_by   uuid NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, le_id, bplace_id) REFERENCES business_place (tenant_id, le_id, bplace_id),
  CHECK (length(prefix) + seq_width <= 16),                    -- Rule 46(b): at most 16 characters
  CHECK (prefix !~ '[/-]{2}' AND prefix !~ '^[/-]'),            -- no doubled or leading separators
  UNIQUE (bplace_id, fiscal_year, doc_kind, prefix)
);

-- Numbers of one GSTIN and year can never collide
CREATE FUNCTION trg_gst_series_unique() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE o gst_series;
BEGIN
  FOR o IN SELECT * FROM gst_series WHERE bplace_id = NEW.bplace_id AND fiscal_year = NEW.fiscal_year
                                     AND series_id <> NEW.series_id LOOP
    IF NEW.prefix = '' OR o.prefix = '' THEN
      RAISE EXCEPTION 'ERP-NUM-004: a number-only series must be the only series of this GSTIN for the year (it would collide with %)',
        CASE WHEN o.prefix = '' THEN 'the existing number-only series' ELSE o.prefix END;
    END IF;
    IF left(NEW.prefix, length(o.prefix)) = o.prefix OR left(o.prefix, length(NEW.prefix)) = NEW.prefix THEN
      RAISE EXCEPTION 'ERP-NUM-005: prefix % overlaps prefix % of the same GSTIN and year; numbers could repeat. Use prefixes where neither starts the other', NEW.prefix, o.prefix;
    END IF;
  END LOOP;
  RETURN NEW;
END $$;
CREATE TRIGGER gst_series_unique BEFORE INSERT OR UPDATE OF prefix, bplace_id, fiscal_year ON gst_series
  FOR EACH ROW EXECUTE FUNCTION trg_gst_series_unique();

-- A series that has issued numbers keeps its format
CREATE FUNCTION trg_gst_series_frozen() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.next_value > 1 AND (NEW.prefix <> OLD.prefix OR NEW.seq_width <> OLD.seq_width OR NEW.bplace_id <> OLD.bplace_id
                              OR NEW.fiscal_year <> OLD.fiscal_year OR NEW.doc_kind <> OLD.doc_kind) THEN
    RAISE EXCEPTION 'ERP-NUM-006: this series has issued numbers; its format can no longer change. Start a new series instead';
  END IF;
  IF NEW.next_value < OLD.next_value THEN RAISE EXCEPTION 'ERP-NUM-007: a series counter never goes back'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER gst_series_frozen BEFORE UPDATE ON gst_series FOR EACH ROW EXECUTE FUNCTION trg_gst_series_frozen();

-- Next number of a GST series (gap-free; the row lock serialises issuers)
CREATE FUNCTION next_gst_number(p_series uuid, OUT doc_number text, OUT doc_prefix text, OUT doc_seq bigint)
LANGUAGE plpgsql AS $$
DECLARE s gst_series;
BEGIN
  SELECT * INTO s FROM gst_series WHERE series_id = p_series FOR UPDATE;
  IF s.series_id IS NULL THEN RAISE EXCEPTION 'ERP-NUM-008: series not found'; END IF;
  IF NOT s.active THEN RAISE EXCEPTION 'ERP-NUM-009: series is inactive'; END IF;
  IF s.next_value >= power(10::numeric, s.seq_width) THEN
    RAISE EXCEPTION 'ERP-NUM-003: series % is exhausted at % digits; start a new series', s.prefix, s.seq_width;
  END IF;
  doc_seq := s.next_value;
  doc_prefix := s.prefix;
  doc_number := s.prefix || lpad(doc_seq::text, s.seq_width, '0');
  UPDATE gst_series SET next_value = next_value + 1 WHERE series_id = p_series;
END $$;

-- Preview without issuing: first and last numbers the series can produce
CREATE FUNCTION gst_series_preview(p_prefix text, p_width int, p_next bigint DEFAULT 1)
RETURNS TABLE (first_number text, last_number text, length int, capacity numeric) LANGUAGE sql IMMUTABLE AS $$
  SELECT p_prefix || lpad(p_next::text, p_width, '0'), p_prefix || repeat('9', p_width),
         length(p_prefix) + p_width, power(10::numeric, p_width) - p_next $$;

ALTER TABLE gst_series ENABLE ROW LEVEL SECURITY; ALTER TABLE gst_series FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON gst_series USING (tenant_id = current_tenant()) WITH CHECK (tenant_id = current_tenant());
GRANT SELECT ON gst_doc_kind TO erp_app;
GRANT SELECT, INSERT, UPDATE ON gst_series TO erp_app;
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON gst_series FOR EACH ROW EXECUTE FUNCTION trg_audit('series_id');

-- The earlier gstin scope of number_series is superseded by gst_series
ALTER TABLE number_series ADD CONSTRAINT no_gstin_scope CHECK (scope <> 'gstin');

-- ------------------------------------------------------------------ 2. opening balances: accept or delete
-- Staged = OB documents in status 'submitted' (validated, not posted). They post only on acceptance.
-- Acceptance is the user's decision, recorded separately from maker-checker approval.
ALTER TABLE journal_header ADD COLUMN accepted_by uuid, ADD COLUMN accepted_at timestamptz;
CREATE OR REPLACE FUNCTION migration_compare(p_le uuid)
RETURNS TABLE (account_code text, legacy_inr numeric, loaded_inr numeric, difference numeric) LANGUAGE sql STABLE AS $$
  WITH loaded AS (
    SELECT a.code::text AS account_code, sum(CASE l.dc WHEN 'D' THEN l.amount_local ELSE -l.amount_local END) AS bal
      FROM journal_line l JOIN journal_header h ON h.doc_id = l.doc_id
      JOIN gl_account a ON a.account_id = l.account_id
      JOIN gl_account_le x ON x.account_id = l.account_id AND x.le_id = l.le_id
     WHERE h.le_id = p_le AND h.doc_type = 'OB' AND h.status IN ('submitted', 'posted') AND NOT x.is_ob_clearing
     GROUP BY a.code),
  legacy AS (SELECT account_code::text, balance_inr FROM legacy_tb WHERE le_id = p_le)
  SELECT coalesce(g.account_code, d.account_code), g.balance_inr, coalesce(d.bal, 0),
         CASE WHEN g.balance_inr IS NULL THEN NULL ELSE coalesce(d.bal, 0) - g.balance_inr END
    FROM legacy g FULL JOIN loaded d ON d.account_code = g.account_code
   ORDER BY 1 $$;

-- Guidance for the acceptance decision
CREATE FUNCTION migration_status(p_le uuid)
RETURNS TABLE (locked boolean, drafts int, staged int, staged_lines int, clearing_inr numeric,
               legacy_rows int, differing int, unmatched_legacy int)
LANGUAGE sql STABLE AS $$
  SELECT (SELECT migration_locked FROM legal_entity WHERE le_id = p_le),
         (SELECT count(*)::int FROM journal_header WHERE le_id = p_le AND doc_type = 'OB' AND status IN ('draft', 'rejected')),
         (SELECT count(*)::int FROM journal_header WHERE le_id = p_le AND doc_type = 'OB' AND status = 'submitted'),
         (SELECT count(*)::int FROM journal_line l JOIN journal_header h ON h.doc_id = l.doc_id
           WHERE h.le_id = p_le AND h.doc_type = 'OB' AND h.status = 'submitted'),
         (SELECT coalesce(sum(CASE l.dc WHEN 'D' THEN l.amount_local ELSE -l.amount_local END), 0)
            FROM journal_line l JOIN journal_header h ON h.doc_id = l.doc_id
            JOIN gl_account_le x ON x.account_id = l.account_id AND x.le_id = l.le_id
           WHERE h.le_id = p_le AND h.doc_type = 'OB' AND h.status IN ('submitted', 'posted') AND x.is_ob_clearing),
         (SELECT count(*)::int FROM legacy_tb WHERE le_id = p_le),
         (SELECT count(*)::int FROM migration_compare(p_le) WHERE difference <> 0),
         (SELECT count(*)::int FROM migration_compare(p_le) WHERE legacy_inr IS NULL)
$$;

-- Accept: the user's decision. Differences or a clearing balance must be acknowledged with a note.
CREATE FUNCTION accept_migration(p_le uuid, p_acknowledge boolean DEFAULT false, p_note text DEFAULT NULL)
RETURNS int LANGUAGE plpgsql AS $$
DECLARE v_user uuid := current_app_user(); st record; d record; n int := 0; v_warn text[] := '{}';
BEGIN
  IF NOT user_can(v_user, p_le, 'migration.manage') THEN RAISE EXCEPTION 'ERP-OB-002: migration.manage needed'; END IF;
  SELECT * INTO st FROM migration_status(p_le);
  IF st.locked THEN RAISE EXCEPTION 'ERP-OB-001: opening balances for this LE are already accepted'; END IF;
  IF st.drafts > 0 THEN RAISE EXCEPTION 'ERP-OB-004: % opening balance document(s) still in draft; submit or discard them first', st.drafts; END IF;
  IF st.staged = 0 THEN RAISE EXCEPTION 'ERP-OB-009: nothing to accept; upload opening balances first'; END IF;
  IF st.clearing_inr <> 0 THEN v_warn := v_warn || format('OB clearing account holds %s', st.clearing_inr); END IF;
  IF st.differing > 0 THEN v_warn := v_warn || format('%s account(s) differ from the legacy trial balance', st.differing); END IF;
  IF st.legacy_rows > 0 AND st.unmatched_legacy > 0 THEN v_warn := v_warn || format('%s loaded account(s) are not in the legacy trial balance', st.unmatched_legacy); END IF;
  IF st.legacy_rows = 0 THEN v_warn := v_warn || 'no legacy trial balance was uploaded for comparison'::text; END IF;
  IF array_length(v_warn, 1) > 0 AND (NOT p_acknowledge OR coalesce(length(trim(p_note)), 0) < 10) THEN
    RAISE EXCEPTION 'ERP-OB-008: acceptance needs acknowledgement and a note (at least 10 characters): %', array_to_string(v_warn, '; ');
  END IF;
  FOR d IN SELECT doc_id FROM journal_header WHERE le_id = p_le AND doc_type = 'OB' AND status = 'submitted' ORDER BY created_at LOOP
    PERFORM validate_journal(d.doc_id, 'close');
    UPDATE journal_header SET approval_note = 'Accepted with the opening balance load', accepted_by = v_user, accepted_at = now()
     WHERE doc_id = d.doc_id;
    PERFORM post_internal(d.doc_id, NULL);
    n := n + 1;
  END LOOP;
  UPDATE legal_entity SET migration_locked = true WHERE le_id = p_le;
  UPDATE period_status SET is_open = false, ever_closed = true WHERE le_id = p_le AND period = 0;
  PERFORM write_audit(current_tenant(), 'migration', p_le::text, 'migration_accepted', NULL,
    jsonb_build_object('documents', n, 'warnings', to_jsonb(v_warn), 'acknowledged', p_acknowledge, 'note', p_note,
                       'comparison', (SELECT jsonb_agg(to_jsonb(c)) FROM migration_compare(p_le) c)));
  RETURN n;
END $$;

-- Delete for reload: discards every staged or draft OB document and the legacy TB. Nothing posted exists yet.
CREATE FUNCTION reset_migration(p_le uuid, p_reason text) RETURNS int LANGUAGE plpgsql AS $$
DECLARE v_user uuid := current_app_user(); n int;
BEGIN
  IF NOT user_can(v_user, p_le, 'migration.manage') THEN RAISE EXCEPTION 'ERP-OB-002: migration.manage needed'; END IF;
  IF EXISTS (SELECT 1 FROM legal_entity WHERE le_id = p_le AND migration_locked) THEN
    RAISE EXCEPTION 'ERP-OB-001: opening balances are accepted; correct them with an OC document';
  END IF;
  IF coalesce(length(trim(p_reason)), 0) < 5 THEN RAISE EXCEPTION 'ERP-OB-011: give a reason for deleting the load'; END IF;
  UPDATE journal_header SET status = 'discarded', approval_note = 'Deleted for reload: ' || p_reason
   WHERE le_id = p_le AND doc_type = 'OB' AND status IN ('draft', 'submitted', 'rejected');
  GET DIAGNOSTICS n = ROW_COUNT;
  DELETE FROM legacy_tb WHERE le_id = p_le;
  PERFORM write_audit(current_tenant(), 'migration', p_le::text, 'migration_deleted_for_reload', NULL,
                      jsonb_build_object('documents', n, 'reason', p_reason));
  RETURN n;
END $$;

-- The exact-match lock is replaced by acceptance
DROP FUNCTION lock_migration(uuid);

-- OB documents post only through acceptance, never one by one
CREATE OR REPLACE FUNCTION approve_journal(p_doc uuid, p_note text DEFAULT NULL) RETURNS text LANGUAGE plpgsql AS $$
DECLARE h journal_header; le legal_entity; v_user uuid := current_app_user(); v_total numeric;
BEGIN
  SELECT * INTO h FROM journal_header WHERE doc_id = p_doc FOR UPDATE;
  SELECT * INTO le FROM legal_entity WHERE le_id = h.le_id;
  IF h.doc_type = 'OB' THEN RAISE EXCEPTION 'ERP-OB-010: opening balances post together when the load is accepted'; END IF;
  IF h.status <> 'submitted' THEN RAISE EXCEPTION 'ERP-WF-003: only a submitted journal can be approved'; END IF;
  IF v_user = h.created_by OR v_user = h.submitted_by THEN RAISE EXCEPTION 'ERP-WF-004: maker cannot approve own journal'; END IF;
  IF NOT user_can(v_user, h.le_id, 'journal.approve') THEN RAISE EXCEPTION 'ERP-WF-006: journal.approve needed'; END IF;
  v_total := journal_total_inr(p_doc);
  IF le.approval_mode = 'tiered' AND v_total > le.jv_threshold_inr
     AND NOT user_can(v_user, h.le_id, 'journal.approve_above_limit') THEN
    RAISE EXCEPTION 'ERP-WF-005: journal of INR % is above the LE limit; a Finance Manager (journal.approve_above_limit) must approve', v_total;
  END IF;
  PERFORM check_oc(p_doc);
  PERFORM validate_journal(p_doc, doc_role_group(h.doc_type));
  UPDATE journal_header SET approval_note = p_note WHERE doc_id = p_doc;
  RETURN post_internal(p_doc, v_user);
END $$;

CREATE OR REPLACE FUNCTION reject_journal(p_doc uuid, p_note text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE h journal_header; v_user uuid := current_app_user();
BEGIN
  SELECT * INTO h FROM journal_header WHERE doc_id = p_doc FOR UPDATE;
  IF h.doc_type = 'OB' THEN RAISE EXCEPTION 'ERP-OB-010: staged opening balances are accepted or deleted as a whole'; END IF;
  IF h.status <> 'submitted' THEN RAISE EXCEPTION 'ERP-WF-003: only a submitted journal can be rejected'; END IF;
  IF v_user = h.created_by THEN RAISE EXCEPTION 'ERP-WF-004: maker cannot reject own journal'; END IF;
  IF NOT user_can(v_user, h.le_id, 'journal.approve') THEN RAISE EXCEPTION 'ERP-WF-006: journal.approve needed'; END IF;
  UPDATE journal_header SET status = 'rejected', approval_note = p_note WHERE doc_id = p_doc;
END $$;

-- Pin search_path on every function, grants
DO $$ DECLARE f record; BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = 'erp' AND p.prokind = 'f' LOOP
    EXECUTE format('ALTER FUNCTION %s SET search_path = erp, public', f.sig);
  END LOOP;
END $$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA erp TO erp_app;

COMMIT;
