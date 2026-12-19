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
SELECT pg_temp.check('Default roles seeded for the tenant', (SELECT count(*) FROM role) = 7, (SELECT string_agg(code, ',' ORDER BY code) FROM role));
SELECT pg_temp.check('Group currency is INR', (SELECT group_currency FROM tenant) = 'INR', 'tenant currency');
SELECT pg_temp.check('Finance Manager needs a second factor', user_needs_mfa(:FM::uuid) AND NOT user_needs_mfa(:MAKER::uuid), 'mfa by sensitive permission');
SELECT pg_temp.expect_error('SoD blocks user.manage + journal.approve',
  format('INSERT INTO erp.user_le_role VALUES (erp.current_tenant(), %L, %L, ''approver'')', :ADMIN, :LE), 'ERP-SOD-001');
INSERT INTO user_le_role VALUES (current_tenant(), :CHECKER, :LE, 'accountant_direct');
SELECT pg_temp.check('SoD warning recorded for post_direct + approve',
  EXISTS (SELECT 1 FROM audit_event WHERE action = 'sod_warning' AND record_key = :CHECKER), 'sod_warning in audit');
DELETE FROM user_le_role WHERE user_id = :CHECKER AND role = 'accountant_direct';

-- ---------------------------------------------------------------- opening balances: exact match, then lock
SELECT pg_temp.as_user(:FC);
INSERT INTO docs SELECT 'ob', pg_temp.jv('2026-11-30', '[{"acct":"100100","dc":"D","amt":250000},{"acct":"999999","dc":"C","amt":250000}]', 'OB');
INSERT INTO docs SELECT 'ob2', pg_temp.jv('2026-11-30', '[{"acct":"999999","dc":"D","amt":250000},{"acct":"300100","dc":"C","amt":250000}]', 'OB');
SELECT submit_journal(id) FROM docs WHERE k IN ('ob', 'ob2');
SELECT pg_temp.as_user(:CHECKER);
SELECT approve_journal(id) FROM docs WHERE k IN ('ob', 'ob2');
SELECT pg_temp.as_user(:FC);
INSERT INTO docs SELECT 'oc_early', pg_temp.jv('2026-12-02', '[{"acct":"100100","dc":"D","amt":100},{"acct":"300100","dc":"C","amt":100}]', 'OC', 'Bank balance short by 100 per statement', (SELECT id FROM docs WHERE k='ob'));
SELECT pg_temp.expect_error('Correction refused before the lock', format('SELECT erp.submit_journal(%L)', (SELECT id FROM docs WHERE k='oc_early')), 'ERP-OC-001');
SELECT discard_journal(id) FROM docs WHERE k = 'oc_early';
SELECT pg_temp.expect_error('Lock needs the legacy trial balance', format('SELECT erp.lock_migration(%L)', :LE), 'ERP-OB-003');
INSERT INTO legacy_tb (tenant_id, le_id, account_code, balance_inr, uploaded_by) VALUES
  (current_tenant(), :LE, '100100', 250100.00, :FC), (current_tenant(), :LE, '300100', -250100.00, :FC);
SELECT pg_temp.expect_error('Lock refused on a 100-rupee difference', format('SELECT erp.lock_migration(%L)', :LE), 'ERP-OB-006');
SELECT pg_temp.check('Comparison shows the difference per account',
  (SELECT string_agg(account_code || '=' || difference, ',' ORDER BY account_code) FROM migration_compare(:LE::uuid)) = '100100=-100.00,300100=100.00',
  (SELECT string_agg(account_code || '=' || difference, ',' ORDER BY account_code) FROM migration_compare(:LE::uuid)));
UPDATE legacy_tb SET balance_inr = CASE account_code WHEN '100100' THEN 250000 ELSE -250000 END WHERE le_id = :LE;
SELECT lock_migration(:LE);
SELECT pg_temp.check('Locked on exact match; migration period closed',
  (SELECT migration_locked FROM legal_entity WHERE le_id = :LE) AND NOT EXISTS (SELECT 1 FROM period_status WHERE le_id = :LE AND period = 0 AND is_open), 'locked');
SELECT pg_temp.check('Lock recorded with the comparison', EXISTS (SELECT 1 FROM audit_event WHERE action = 'migration_locked'), 'audit');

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

SELECT pg_temp.check('Audit chain intact', verify_audit_chain(current_tenant()) IS NULL, (SELECT count(*) || ' events' FROM audit_event));

RESET ROLE;
\echo
SELECT n, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result, test, left(detail, 80) AS detail FROM results ORDER BY n;
SELECT count(*) FILTER (WHERE ok) || ' of ' || count(*) || ' checks pass' AS summary FROM results;
