-- Smoke test for 0003: approval modes, permissions, SoD, numbering parts, exact-match lock, evidenced OB corrections.
-- Run after 0001-0003 and seed/0001_synthetic_abg.sql. Runs as erp_app (RLS active).
\set ON_ERROR_STOP 1
SET search_path = erp, public;
SET client_min_messages = warning;
CREATE TEMP TABLE results (n serial, test text, ok boolean, detail text);
GRANT ALL ON results TO erp_app; GRANT ALL ON SEQUENCE results_n_seq TO erp_app;
CREATE FUNCTION pg_temp.expect_error(p_test text, p_sql text, p_code text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN EXECUTE p_sql; INSERT INTO results (test, ok, detail) VALUES (p_test, false, 'no error raised');
  EXCEPTION WHEN OTHERS THEN INSERT INTO results (test, ok, detail) VALUES (p_test, SQLERRM LIKE '%' || p_code || '%', SQLERRM); END;
END $$;
CREATE FUNCTION pg_temp.check(p_test text, p_ok boolean, p_detail text) RETURNS void LANGUAGE sql AS
$$ INSERT INTO results (test, ok, detail) VALUES (p_test, coalesce(p_ok, false), p_detail) $$;
CREATE FUNCTION pg_temp.as_user(u text) RETURNS void LANGUAGE sql AS $$ SELECT set_config('app.user_id', u, false) $$;
CREATE FUNCTION pg_temp.jv(p_date date, p_lines jsonb, p_type text DEFAULT 'JV', p_text text DEFAULT NULL, p_corrects uuid DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE d uuid; l jsonb; i int := 0;
BEGIN
  INSERT INTO erp.journal_header (tenant_id, le_id, doc_type, doc_date, posting_date, doc_currency, created_by, header_text, corrects_doc)
  VALUES (erp.current_tenant(), 'b0000000-0000-0000-0000-000000000001', p_type, p_date, p_date, 'INR', erp.current_app_user(), p_text, p_corrects)
  RETURNING doc_id INTO d;
  FOR l IN SELECT * FROM jsonb_array_elements(p_lines) LOOP
    i := i + 1;
    INSERT INTO erp.journal_line (tenant_id, doc_id, line_no, le_id, account_id, dc, amount_doc, bplace_id, pc_id, cc_id)
    SELECT erp.current_tenant(), d, i, 'b0000000-0000-0000-0000-000000000001', a.account_id, l->>'dc', (l->>'amt')::numeric,
           'c0000000-0000-0000-0000-000000000001', 'e0000000-0000-0000-0000-000000000003',
           CASE WHEN a.is_pnl THEN 'f0000000-0000-0000-0000-000000000001'::uuid END
      FROM erp.gl_account a WHERE a.code = l->>'acct';
  END LOOP;
  RETURN d;
END $$;
CREATE TEMP TABLE docs (k text PRIMARY KEY, id uuid);
GRANT ALL ON docs TO erp_app;

SET ROLE erp_app;
SELECT set_config('app.tenant_id', 'a0000000-0000-0000-0000-000000000001', false);
\set LE '''b0000000-0000-0000-0000-000000000001'''
\set MAKER '''30000000-0000-0000-0000-000000000001'''
\set CHECKER '''30000000-0000-0000-0000-000000000002'''
\set FM '''30000000-0000-0000-0000-000000000003'''
\set FC '''30000000-0000-0000-0000-000000000004'''
\set ADMIN '''30000000-0000-0000-0000-000000000005'''

-- ---------------------------------------------------------------- roles, currency, SoD
SELECT pg_temp.check('Default roles seeded for the tenant', (SELECT count(*) FROM role) = 9, (SELECT string_agg(code, ',' ORDER BY code) FROM role));
SELECT pg_temp.check('Group currency is INR', (SELECT group_currency FROM tenant) = 'INR', 'tenant currency');
SELECT pg_temp.check('Finance Manager needs a second factor', user_needs_mfa(:FM::uuid) AND NOT user_needs_mfa(:MAKER::uuid), 'mfa by sensitive permission');
SELECT pg_temp.expect_error('SoD blocks user.manage + journal.approve',
  format('INSERT INTO erp.user_le_role VALUES (erp.current_tenant(), %L, %L, ''approver'')', :ADMIN, :LE), 'ERP-SOD-001');
INSERT INTO user_le_role VALUES (current_tenant(), :CHECKER, :LE, 'accountant_direct');
SELECT pg_temp.check('SoD warning recorded for post_direct + approve',
  EXISTS (SELECT 1 FROM audit_event WHERE action = 'sod_warning' AND record_key = :CHECKER), 'sod_warning in audit');
DELETE FROM user_le_role WHERE user_id = :CHECKER AND role = 'accountant_direct';

-- ---------------------------------------------------------------- opening balances: staged, then accept or delete
SELECT pg_temp.as_user(:FC);
INSERT INTO docs SELECT 'ob', pg_temp.jv('2026-11-30', '[{"acct":"100100","dc":"D","amt":250000},{"acct":"999999","dc":"C","amt":250000}]', 'OB');
INSERT INTO docs SELECT 'ob2', pg_temp.jv('2026-11-30', '[{"acct":"999999","dc":"D","amt":250000},{"acct":"300100","dc":"C","amt":250000}]', 'OB');
SELECT submit_journal(id) FROM docs WHERE k IN ('ob', 'ob2');
SELECT pg_temp.check('Submitted OB documents wait as a staged load',
  (SELECT staged = 2 AND drafts = 0 AND clearing_inr = 0 FROM migration_status(:LE::uuid)), 'staged');
SELECT pg_temp.as_user(:CHECKER);
SELECT pg_temp.expect_error('OB documents are not approved one by one', format('SELECT erp.approve_journal(%L)', (SELECT id FROM docs WHERE k='ob')), 'ERP-OB-010');
SELECT pg_temp.as_user(:FC);
INSERT INTO docs SELECT 'oc_early', pg_temp.jv('2026-12-02', '[{"acct":"100100","dc":"D","amt":100},{"acct":"300100","dc":"C","amt":100}]', 'OC', 'Bank balance short by 100 per statement', (SELECT id FROM docs WHERE k='ob'));
SELECT pg_temp.expect_error('Correction refused before acceptance', format('SELECT erp.submit_journal(%L)', (SELECT id FROM docs WHERE k='oc_early')), 'ERP-OC-001');
SELECT discard_journal(id) FROM docs WHERE k = 'oc_early';
SELECT pg_temp.expect_error('Acceptance without a legacy TB needs acknowledgement', format('SELECT erp.accept_migration(%L)', :LE), 'ERP-OB-008');
INSERT INTO legacy_tb (tenant_id, le_id, account_code, balance_inr, uploaded_by) VALUES
  (current_tenant(), :LE, '100100', 250100.00, :FC), (current_tenant(), :LE, '300100', -250100.00, :FC);
SELECT pg_temp.check('Comparison guides with the difference per account',
  (SELECT string_agg(account_code || '=' || difference, ',' ORDER BY account_code) FROM migration_compare(:LE::uuid)) = '100100=-100.00,300100=100.00',
  (SELECT string_agg(account_code || '=' || difference, ',' ORDER BY account_code) FROM migration_compare(:LE::uuid)));
SELECT pg_temp.expect_error('Differences need an acknowledgement with a note', format('SELECT erp.accept_migration(%L, true, %L)', :LE, 'ok'), 'ERP-OB-008');
SELECT pg_temp.check('Delete for reload discards the staged load', reset_migration(:LE, 'Wrong file exported from the old system') = 2, 'deleted 2');
SELECT pg_temp.check('Nothing staged and no legacy TB after delete', (SELECT staged = 0 AND legacy_rows = 0 FROM migration_status(:LE::uuid)), 'empty');
SELECT pg_temp.check('Delete for reload is in the audit trail', EXISTS (SELECT 1 FROM audit_event WHERE action = 'migration_deleted_for_reload'), 'audit');
-- reload and accept
UPDATE docs SET id = pg_temp.jv('2026-11-30', '[{"acct":"100100","dc":"D","amt":250000},{"acct":"999999","dc":"C","amt":250000}]', 'OB') WHERE k = 'ob';
UPDATE docs SET id = pg_temp.jv('2026-11-30', '[{"acct":"999999","dc":"D","amt":250000},{"acct":"300100","dc":"C","amt":250000}]', 'OB') WHERE k = 'ob2';
SELECT submit_journal(id) FROM docs WHERE k IN ('ob', 'ob2');
INSERT INTO legacy_tb (tenant_id, le_id, account_code, balance_inr, uploaded_by) VALUES
  (current_tenant(), :LE, '100100', 250000, :FC), (current_tenant(), :LE, '300100', -250000, :FC);
SELECT pg_temp.check('Clean load accepted without acknowledgement', accept_migration(:LE) = 2, 'accepted');
SELECT pg_temp.check('Accepted: posted, locked, migration period closed',
  (SELECT migration_locked FROM legal_entity WHERE le_id = :LE)
  AND NOT EXISTS (SELECT 1 FROM period_status WHERE le_id = :LE AND period = 0 AND is_open)
  AND (SELECT count(*) = 2 FROM journal_header WHERE doc_type = 'OB' AND status = 'posted'), 'locked');
SELECT pg_temp.check('Acceptance recorded with the comparison', EXISTS (SELECT 1 FROM audit_event WHERE action = 'migration_accepted'), 'audit');
SELECT pg_temp.expect_error('Accepted load cannot be deleted', format('SELECT erp.reset_migration(%L, %L)', :LE, 'try again'), 'ERP-OB-001');

-- ---------------------------------------------------------------- evidenced correction after the lock
INSERT INTO docs SELECT 'oc', pg_temp.jv('2026-12-02', '[{"acct":"100100","dc":"D","amt":100},{"acct":"300100","dc":"C","amt":100}]', 'OC', 'short', (SELECT id FROM docs WHERE k='ob'));
SELECT pg_temp.expect_error('Correction needs a reason', format('SELECT erp.submit_journal(%L)', (SELECT id FROM docs WHERE k='oc')), 'ERP-OC-003');
UPDATE journal_header SET header_text = 'Bank statement of 30 Nov shows 100 more than the legacy ledger' WHERE doc_id = (SELECT id FROM docs WHERE k='oc');
SELECT pg_temp.expect_error('Correction needs evidence', format('SELECT erp.submit_journal(%L)', (SELECT id FROM docs WHERE k='oc')), 'ERP-OC-004');
INSERT INTO journal_evidence (tenant_id, doc_id, file_name, content_type, size_bytes, sha256, content, note, uploaded_by)
SELECT current_tenant(), id, 'hdfc-statement-nov26.pdf', 'application/pdf', 17, sha256('%PDF-1.4 statement'::bytea), '%PDF-1.4 statement'::bytea, 'Closing balance page', :FC FROM docs WHERE k='oc';
SELECT pg_temp.expect_error('Evidence fingerprint must match its content',
  format('INSERT INTO erp.journal_evidence (tenant_id, doc_id, file_name, content_type, size_bytes, sha256, content, uploaded_by) VALUES (erp.current_tenant(), %L, ''x.pdf'', ''application/pdf'', 3, sha256(''abc''::bytea), ''abd''::bytea, %L)', (SELECT id FROM docs WHERE k='oc'), :FC),
  'check constraint');
SELECT pg_temp.expect_error('Evidence cannot be changed', 'UPDATE erp.journal_evidence SET note = ''x''', 'permission denied');
SELECT submit_journal(id) FROM docs WHERE k='oc';
SELECT pg_temp.check('Correction waits for a second person', (SELECT status FROM journal_header WHERE doc_id=(SELECT id FROM docs WHERE k='oc')) = 'submitted', 'submitted');
SELECT pg_temp.as_user(:CHECKER);
SELECT pg_temp.check('Correction posts as OC', approve_journal(id) = 'OC/XYZL/2026-27/000001', 'OC number') FROM docs WHERE k='oc';
SELECT pg_temp.check('Number stored as prefix + running serial',
  (SELECT doc_prefix = 'OC/XYZL/2026-27/' AND doc_seq = 1 FROM journal_header WHERE doc_id = (SELECT id FROM docs WHERE k='oc')),
  (SELECT doc_prefix || ' + ' || doc_seq FROM journal_header WHERE doc_id = (SELECT id FROM docs WHERE k='oc')));
SELECT pg_temp.check('Original OB untouched', (SELECT amount_local FROM journal_line WHERE doc_id = (SELECT id FROM docs WHERE k='ob') AND line_no = 1) = 250000, 'OB amount');
SELECT pg_temp.expect_error('OB is never reversed', format('SELECT erp.reverse_journal(%L, ''2026-12-02'')', (SELECT id FROM docs WHERE k='ob')), 'ERP-FI-033');

-- ---------------------------------------------------------------- approval modes
UPDATE legal_entity SET approval_mode = 'direct' WHERE le_id = :LE;
INSERT INTO user_le_role VALUES (current_tenant(), :MAKER, :LE, 'accountant_direct');
SELECT pg_temp.as_user(:MAKER);
INSERT INTO docs SELECT 'direct', pg_temp.jv('2026-12-03', '[{"acct":"500300","dc":"D","amt":250},{"acct":"100100","dc":"C","amt":250}]');
SELECT submit_journal(id) FROM docs WHERE k='direct';
SELECT pg_temp.check('Direct mode: holder of post_direct posts at once',
  (SELECT status = 'posted' AND approved_by IS NULL AND doc_seq = 1 AND doc_prefix = 'JV/XYZL/2026-27/' FROM journal_header WHERE doc_id=(SELECT id FROM docs WHERE k='direct')), 'posted directly');
DELETE FROM user_le_role WHERE user_id = :MAKER AND role = 'accountant_direct';
INSERT INTO docs SELECT 'nodirect', pg_temp.jv('2026-12-03', '[{"acct":"500300","dc":"D","amt":40},{"acct":"100100","dc":"C","amt":40}]');
SELECT submit_journal(id) FROM docs WHERE k='nodirect';
SELECT pg_temp.check('Direct mode: others still go to an approver', (SELECT status FROM journal_header WHERE doc_id=(SELECT id FROM docs WHERE k='nodirect')) = 'submitted', 'submitted');

UPDATE legal_entity SET approval_mode = 'maker_checker' WHERE le_id = :LE;
INSERT INTO docs SELECT 'big', pg_temp.jv('2026-12-04', '[{"acct":"500200","dc":"D","amt":900000},{"acct":"100100","dc":"C","amt":900000}]');
SELECT submit_journal(id) FROM docs WHERE k='big';
SELECT pg_temp.as_user(:CHECKER);
SELECT pg_temp.check('Maker-checker mode: no escalation above the limit', approve_journal(id) LIKE 'JV/XYZL/2026-27/%', 'approver posts 9 lakh') FROM docs WHERE k='big';

UPDATE legal_entity SET approval_mode = 'tiered' WHERE le_id = :LE;
SELECT pg_temp.as_user(:MAKER);
INSERT INTO docs SELECT 'big2', pg_temp.jv('2026-12-04', '[{"acct":"500200","dc":"D","amt":900000},{"acct":"100100","dc":"C","amt":900000}]');
SELECT submit_journal(id) FROM docs WHERE k='big2';
SELECT pg_temp.as_user(:CHECKER);
SELECT pg_temp.expect_error('Tiered mode: escalates above the limit', format('SELECT erp.approve_journal(%L)', (SELECT id FROM docs WHERE k='big2')), 'ERP-WF-005');

-- ---------------------------------------------------------------- discard
SELECT pg_temp.as_user(:MAKER);
INSERT INTO docs SELECT 'scrap', pg_temp.jv('2026-12-05', '[{"acct":"500300","dc":"D","amt":1},{"acct":"100100","dc":"C","amt":1}]');
SELECT pg_temp.as_user(:CHECKER);
SELECT pg_temp.expect_error('Only the maker discards', format('SELECT erp.discard_journal(%L)', (SELECT id FROM docs WHERE k='scrap')), 'ERP-WF-009');
SELECT pg_temp.as_user(:MAKER);
SELECT discard_journal(id) FROM docs WHERE k='scrap';
SELECT pg_temp.check('Discarded, not deleted', (SELECT status FROM journal_header WHERE doc_id=(SELECT id FROM docs WHERE k='scrap')) = 'discarded', 'status');

-- ---------------------------------------------------------------- GST series per GSTIN, format chosen by the organisation
\set UP '''c0000000-0000-0000-0000-000000000001'''
\set KA '''c0000000-0000-0000-0000-000000000003'''
\set GJ '''c0000000-0000-0000-0000-000000000002'''
\set UVW '''b0000000-0000-0000-0000-000000000002'''
INSERT INTO gst_series (tenant_id, le_id, bplace_id, fiscal_year, doc_kind, prefix, seq_width, created_by)
VALUES (current_tenant(), :LE, :UP, 2026, 'INV', 'INV/2627/', 5, :FC), (current_tenant(), :LE, :UP, 2026, 'CRN', 'CN/2627/', 5, :FC);
SELECT pg_temp.check('Slash-separated series per GSTIN', (SELECT count(*) = 2 FROM gst_series WHERE bplace_id = :UP), 'two series');
SELECT pg_temp.expect_error('Overlapping prefixes of one GSTIN refused',
  format('INSERT INTO erp.gst_series (tenant_id, le_id, bplace_id, fiscal_year, doc_kind, prefix, seq_width, created_by) VALUES (erp.current_tenant(), %L, %L, 2026, ''DBN'', ''INV/2627/1'', 4, %L)', :LE, :UP, :FC), 'ERP-NUM-005');
SELECT pg_temp.expect_error('Number-only series must stand alone',
  format('INSERT INTO erp.gst_series (tenant_id, le_id, bplace_id, fiscal_year, doc_kind, prefix, seq_width, created_by) VALUES (erp.current_tenant(), %L, %L, 2026, ''BOS'', '''', 8, %L)', :LE, :UP, :FC), 'ERP-NUM-004');
INSERT INTO gst_series (tenant_id, le_id, bplace_id, fiscal_year, doc_kind, prefix, seq_width, created_by)
VALUES (current_tenant(), :LE, :KA, 2026, 'INV', '', 6, :FC);
SELECT pg_temp.check('Another GSTIN keeps its own series (number only)', (SELECT count(*) = 1 FROM gst_series WHERE bplace_id = :KA), 'KA number-only');
SELECT pg_temp.expect_error('More than 16 characters refused',
  format('INSERT INTO erp.gst_series (tenant_id, le_id, bplace_id, fiscal_year, doc_kind, prefix, seq_width, created_by) VALUES (erp.current_tenant(), %L, %L, 2027, ''INV'', ''INVOICE/2027-28/'', 1, %L)', :LE, :UP, :FC), 'check constraint');
SELECT pg_temp.expect_error('Only letters, digits, / and - allowed',
  format('INSERT INTO erp.gst_series (tenant_id, le_id, bplace_id, fiscal_year, doc_kind, prefix, seq_width, created_by) VALUES (erp.current_tenant(), %L, %L, 2027, ''INV'', ''INV 27'', 5, %L)', :LE, :UP, :FC), 'check constraint');
SELECT pg_temp.check('Numbers issue gap-free with prefix and serial',
  (SELECT doc_number FROM next_gst_number((SELECT series_id FROM gst_series WHERE bplace_id = :UP AND doc_kind = 'INV'))) = 'INV/2627/00001'
  AND (SELECT doc_number || '|' || doc_prefix || '|' || doc_seq FROM next_gst_number((SELECT series_id FROM gst_series WHERE bplace_id = :UP AND doc_kind = 'INV'))) = 'INV/2627/00002|INV/2627/|2',
  'INV/2627/00001, 00002');
SELECT pg_temp.expect_error('Format frozen once numbers are issued',
  format('UPDATE erp.gst_series SET prefix = ''IN/2627/'' WHERE bplace_id = %L AND doc_kind = ''INV''', :UP), 'ERP-NUM-006');
INSERT INTO gst_series (tenant_id, le_id, bplace_id, fiscal_year, doc_kind, prefix, seq_width, created_by)
VALUES (current_tenant(), :UVW, :GJ, 2026, 'INV', 'INV2627', 5, :FC), (current_tenant(), :UVW, :GJ, 2026, 'DLC', 'D', 1, :FC);
SELECT pg_temp.check('Series without separators', (SELECT doc_number FROM next_gst_number((SELECT series_id FROM gst_series WHERE bplace_id = :GJ AND doc_kind = 'INV'))) = 'INV262700001', 'INV262700001');
UPDATE gst_series SET next_value = 9 WHERE bplace_id = :GJ AND doc_kind = 'DLC';
SELECT next_gst_number(series_id) FROM gst_series WHERE bplace_id = :GJ AND doc_kind = 'DLC';
SELECT pg_temp.expect_error('Exhausted series refuses further numbers',
  format('SELECT erp.next_gst_number(%L)', (SELECT series_id FROM gst_series WHERE bplace_id = :GJ AND doc_kind = 'DLC')), 'ERP-NUM-003');

SELECT pg_temp.check('Audit chain intact', verify_audit_chain(current_tenant()) IS NULL, (SELECT count(*) || ' events' FROM audit_event));

RESET ROLE;
\echo
SELECT n, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result, test, left(detail, 80) AS detail FROM results ORDER BY n;
SELECT count(*) FILTER (WHERE ok) || ' of ' || count(*) || ' checks pass' AS summary FROM results;
