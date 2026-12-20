-- Phase 0 Ledger Core smoke test. Runs as erp_app (RLS active).
-- Synthetic group "ABG" (2 LEs, group currency USD) + independent-rollout tenant "SOLO".
\set ON_ERROR_STOP 1
SET search_path = erp, public;
SET client_min_messages = warning;

CREATE TEMP TABLE results (n serial, test text, ok boolean, detail text);
GRANT ALL ON results TO erp_app; GRANT ALL ON SEQUENCE results_n_seq TO erp_app;

CREATE FUNCTION pg_temp.expect_error(p_test text, p_sql text, p_code text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    EXECUTE p_sql;
    INSERT INTO results (test, ok, detail) VALUES (p_test, false, 'no error raised');
  EXCEPTION WHEN OTHERS THEN
    INSERT INTO results (test, ok, detail) VALUES (p_test, SQLERRM LIKE '%' || p_code || '%', SQLERRM);
  END;
END $$;
CREATE FUNCTION pg_temp.check(p_test text, p_ok boolean, p_detail text) RETURNS void LANGUAGE sql AS
$$ INSERT INTO results (test, ok, detail) VALUES (p_test, coalesce(p_ok, false), p_detail) $$;
CREATE FUNCTION pg_temp.as_user(u text) RETURNS void LANGUAGE sql AS
$$ SELECT set_config('app.user_id', u, false) $$;

SET ROLE erp_app;

-- ------------------------------------------------------------------ seed
SELECT set_config('app.tenant_id', 'a0000000-0000-0000-0000-000000000001', false);
INSERT INTO tenant VALUES ('a0000000-0000-0000-0000-000000000001', 'ABG', 'AB Group (synthetic)', 'USD');
INSERT INTO legal_entity (le_id, tenant_id, code, short_code, name, pan, jv_threshold_inr) VALUES
 ('b0000000-0000-0000-0000-000000000001','a0000000-0000-0000-0000-000000000001','XYZL','XZ','XYZ Oils Ltd','XYZPL1234C', 500000),
 ('b0000000-0000-0000-0000-000000000002','a0000000-0000-0000-0000-000000000001','UVWL','UV','UVW Trading Ltd','UVWPL5678D', 500000);
INSERT INTO business_place (bplace_id, tenant_id, le_id, code, gstin, name) VALUES
 ('c0000000-0000-0000-0000-000000000001','a0000000-0000-0000-0000-000000000001','b0000000-0000-0000-0000-000000000001','XYZ-UP','09XYZPL1234C1Z5','XYZ Mathura'),
 ('c0000000-0000-0000-0000-000000000002','a0000000-0000-0000-0000-000000000001','b0000000-0000-0000-0000-000000000002','UVW-GJ','24UVWPL5678D1Z2','UVW Rajkot');
INSERT INTO plant (plant_id, tenant_id, le_id, bplace_id, code, name, function) VALUES
 ('c1000000-0000-0000-0000-000000000001','a0000000-0000-0000-0000-000000000001','b0000000-0000-0000-0000-000000000001','c0000000-0000-0000-0000-000000000001','01XZ','Mathura plant','COF');
INSERT INTO segment (segment_id, tenant_id, code, name, kind, description) VALUES
 ('d0000000-0000-0000-0000-000000000001','a0000000-0000-0000-0000-000000000001','P','Production & Processing','unit', 'Test definition'),
 ('d0000000-0000-0000-0000-000000000011','a0000000-0000-0000-0000-000000000001','E','Edible oil','product', 'Test definition');
INSERT INTO profit_centre (pc_id, tenant_id, segment_id, product_segment_id, plant_id, code, name, description) VALUES
 ('e0000000-0000-0000-0000-000000000001','a0000000-0000-0000-0000-000000000001','d0000000-0000-0000-0000-000000000001','d0000000-0000-0000-0000-000000000011','c1000000-0000-0000-0000-000000000001','01XZPE','Production - Edible Oil', 'Test definition');
INSERT INTO cc_template (tenant_id, letter, num, name, description) VALUES ('a0000000-0000-0000-0000-000000000001', 'A', '01', 'Admin', 'Test definition');
INSERT INTO cost_centre (cc_id, tenant_id, le_id, pc_id, code, name) VALUES
 ('f0000000-0000-0000-0000-000000000001','a0000000-0000-0000-0000-000000000001','b0000000-0000-0000-0000-000000000001','e0000000-0000-0000-0000-000000000001','01XZPEA01','Admin');

INSERT INTO gl_account (account_id, tenant_id, code, name, acct_type) VALUES
 ('10000000-0000-0000-0000-000000000001','a0000000-0000-0000-0000-000000000001','100100','Bank - HDFC','asset'),
 ('10000000-0000-0000-0000-000000000002','a0000000-0000-0000-0000-000000000001','110100','Customers control','asset'),
 ('10000000-0000-0000-0000-000000000003','a0000000-0000-0000-0000-000000000001','200100','Vendors control','liability'),
 ('10000000-0000-0000-0000-000000000004','a0000000-0000-0000-0000-000000000001','300100','Share capital','equity'),
 ('10000000-0000-0000-0000-000000000005','a0000000-0000-0000-0000-000000000001','300900','Retained earnings','equity'),
 ('10000000-0000-0000-0000-000000000006','a0000000-0000-0000-0000-000000000001','400100','Sales','income'),
 ('10000000-0000-0000-0000-000000000007','a0000000-0000-0000-0000-000000000001','500100','Rent','expense'),
 ('10000000-0000-0000-0000-000000000008','a0000000-0000-0000-0000-000000000001','999999','OB clearing','equity');
INSERT INTO gl_account_le (tenant_id, account_id, le_id, recon, open_item_mgmt, is_ob_clearing)
SELECT 'a0000000-0000-0000-0000-000000000001', account_id, le,
       CASE code WHEN '110100' THEN 'customer'::recon_type WHEN '200100' THEN 'vendor' ELSE 'none' END,
       code IN ('110100','200100'), code = '999999'
FROM gl_account CROSS JOIN (VALUES ('b0000000-0000-0000-0000-000000000001'::uuid),('b0000000-0000-0000-0000-000000000002'::uuid)) v(le);

INSERT INTO business_partner (bp_id, tenant_id, code, name, pan, msme_category) VALUES
 ('20000000-0000-0000-0000-000000000001','a0000000-0000-0000-0000-000000000001','V0001','Shree Krishna Transport','SKTPA1111A','micro');
INSERT INTO bp_gstin VALUES ('a0000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001','09SKTPA1111A1Z3');
INSERT INTO bp_le_role (tenant_id, bp_id, le_id, role, recon_account, payment_terms) VALUES
 ('a0000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001','b0000000-0000-0000-0000-000000000001','vendor','10000000-0000-0000-0000-000000000003','N30');

INSERT INTO app_user (user_id, tenant_id, email, display_name) VALUES
 ('30000000-0000-0000-0000-000000000001','a0000000-0000-0000-0000-000000000001','maker@abg.test','Maker'),
 ('30000000-0000-0000-0000-000000000002','a0000000-0000-0000-0000-000000000001','checker@abg.test','Checker'),
 ('30000000-0000-0000-0000-000000000003','a0000000-0000-0000-0000-000000000001','fm@abg.test','Senior'),
 ('30000000-0000-0000-0000-000000000004','a0000000-0000-0000-0000-000000000001','fc@abg.test','Finance Controller'),
 ('30000000-0000-0000-0000-000000000005','a0000000-0000-0000-0000-000000000001','admin@abg.test','Super Admin');
INSERT INTO user_le_role SELECT 'a0000000-0000-0000-0000-000000000001', u, 'b0000000-0000-0000-0000-000000000001', r FROM (VALUES
 ('30000000-0000-0000-0000-000000000001'::uuid,'accountant'), ('30000000-0000-0000-0000-000000000002','approver'),
 ('30000000-0000-0000-0000-000000000003','finance_manager'), ('30000000-0000-0000-0000-000000000004','finance_controller'),
 ('30000000-0000-0000-0000-000000000005','super_admin')) v(u, r);

INSERT INTO exchange_rate (tenant_id, rate_type, from_currency, to_currency, valid_from, rate) VALUES
 ('a0000000-0000-0000-0000-000000000001','M','INR','USD','2026-04-01',0.011765),
 ('a0000000-0000-0000-0000-000000000001','M','USD','INR','2026-04-01',85.000000);

SELECT create_fiscal_year('a0000000-0000-0000-0000-000000000001','b0000000-0000-0000-0000-000000000001',2026::smallint);
INSERT INTO fiscal_period VALUES ('a0000000-0000-0000-0000-000000000001','b0000000-0000-0000-0000-000000000001',2026,0,'migration','2026-11-30','2026-11-30');
INSERT INTO period_status (tenant_id, le_id, fiscal_year, period, role_group) SELECT
 'a0000000-0000-0000-0000-000000000001','b0000000-0000-0000-0000-000000000001',2026,0,g FROM unnest(enum_range(NULL::posting_role_group)) g;

SELECT pg_temp.as_user('30000000-0000-0000-0000-000000000004');   -- FC opens Dec for finance, migration for close
SELECT set_period('b0000000-0000-0000-0000-000000000001', 2026::smallint, 9::smallint, 'finance', true);
SELECT set_period('b0000000-0000-0000-0000-000000000001', 2026::smallint, 0::smallint, 'close', true);

-- helper to create a JV quickly
CREATE FUNCTION pg_temp.jv(p_date date, p_lines jsonb, p_cur char DEFAULT 'INR', p_type text DEFAULT 'JV') RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE d uuid; l jsonb; i int := 0;
BEGIN
  INSERT INTO erp.journal_header (tenant_id, le_id, doc_type, doc_date, posting_date, doc_currency, created_by)
  VALUES (erp.current_tenant(), 'b0000000-0000-0000-0000-000000000001', p_type, p_date, p_date, p_cur, erp.current_app_user())
  RETURNING doc_id INTO d;
  FOR l IN SELECT * FROM jsonb_array_elements(p_lines) LOOP
    i := i + 1;
    INSERT INTO erp.journal_line (tenant_id, doc_id, line_no, le_id, account_id, dc, amount_doc, bplace_id, pc_id, cc_id, bp_id, bp_role, due_date)
    SELECT erp.current_tenant(), d, i, 'b0000000-0000-0000-0000-000000000001', a.account_id, l->>'dc', (l->>'amt')::numeric,
           'c0000000-0000-0000-0000-000000000001', 'e0000000-0000-0000-0000-000000000001',
           CASE WHEN a.is_pnl THEN 'f0000000-0000-0000-0000-000000000001'::uuid END,
           (l->>'bp')::uuid, (l->>'role')::erp.bp_role, (l->>'due')::date
      FROM erp.gl_account a WHERE a.code = l->>'acct';
  END LOOP;
  RETURN d;
END $$;

-- ------------------------------------------------------------------ tests
-- OB: migration period, staged load accepted by the user
SELECT pg_temp.as_user('30000000-0000-0000-0000-000000000004');
CREATE TEMP TABLE docs (k text PRIMARY KEY, id uuid);
INSERT INTO docs SELECT 'ob1', pg_temp.jv('2026-11-30', '[{"acct":"100100","dc":"D","amt":1000000},{"acct":"999999","dc":"C","amt":1000000}]', 'INR', 'OB');
INSERT INTO docs SELECT 'ob2', pg_temp.jv('2026-11-30', '[{"acct":"999999","dc":"D","amt":1000000},{"acct":"300100","dc":"C","amt":1000000}]', 'INR', 'OB');
SELECT submit_journal(id) FROM docs WHERE k IN ('ob1','ob2');
-- staged; the user accepts the whole load (no legacy TB here, so acknowledgement and a note are needed)
SELECT pg_temp.check('OB load accepted as a whole',
  accept_migration('b0000000-0000-0000-0000-000000000001', true, 'Smoke test load without a legacy trial balance') = 2, 'accepted');
SELECT pg_temp.check('OB posted with OB numbering', (SELECT string_agg(doc_number, ',' ORDER BY doc_number) FROM journal_header WHERE doc_type='OB') = 'OB/XYZL/2026-27/000001,OB/XYZL/2026-27/000002',
       (SELECT string_agg(doc_number, ',' ORDER BY doc_number) FROM journal_header WHERE doc_type='OB'));
SELECT pg_temp.check('OB clearing nets to zero', (SELECT balance_inr FROM v_trial_balance WHERE account_code='999999') = 0, 'OB clearing balance');
SELECT pg_temp.as_user('30000000-0000-0000-0000-000000000004');
INSERT INTO docs SELECT 'ob3', pg_temp.jv('2026-11-30', '[{"acct":"100100","dc":"D","amt":5},{"acct":"999999","dc":"C","amt":5}]', 'INR', 'OB');
SELECT pg_temp.expect_error('OB refused after lock', format('SELECT erp.submit_journal(%L)', (SELECT id FROM docs WHERE k='ob3')), 'ERP-OB-001');

-- Normal JV: maker -> checker
SELECT pg_temp.as_user('30000000-0000-0000-0000-000000000001');
INSERT INTO docs SELECT 'jv1', pg_temp.jv('2026-12-05', '[{"acct":"500100","dc":"D","amt":45000},{"acct":"100100","dc":"C","amt":45000}]');
SELECT submit_journal(id) FROM docs WHERE k='jv1';
SELECT pg_temp.expect_error('Maker cannot approve own JV', format('SELECT erp.approve_journal(%L)', (SELECT id FROM docs WHERE k='jv1')), 'ERP-WF-004');
SELECT pg_temp.as_user('30000000-0000-0000-0000-000000000002');
SELECT pg_temp.check('JV posts with LE series', approve_journal(id) = 'JV/XYZL/2026-27/000001', 'first JV number') FROM docs WHERE k='jv1';
SELECT pg_temp.check('Segment derived from profit centre', (SELECT bool_and(segment_id = 'd0000000-0000-0000-0000-000000000001') FROM journal_line WHERE doc_id=(SELECT id FROM docs WHERE k='jv1')), 'segment');
SELECT pg_temp.check('Group currency (USD) filled', (SELECT amount_group FROM journal_line WHERE doc_id=(SELECT id FROM docs WHERE k='jv1') AND line_no=1) = 529.43, 'USD 45000*0.011765');

-- Posting checks
SELECT pg_temp.as_user('30000000-0000-0000-0000-000000000001');
INSERT INTO docs SELECT 'bad1', pg_temp.jv('2026-12-06', '[{"acct":"500100","dc":"D","amt":100},{"acct":"100100","dc":"C","amt":90}]');
SELECT pg_temp.expect_error('Unbalanced journal refused', format('SELECT erp.submit_journal(%L)', (SELECT id FROM docs WHERE k='bad1')), 'ERP-FI-001');
SELECT pg_temp.expect_error('Cost centre required on P&L',
  $q$INSERT INTO erp.journal_line (tenant_id, doc_id, line_no, le_id, account_id, dc, amount_doc, bplace_id, pc_id)
     SELECT erp.current_tenant(), d.id, 9, 'b0000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000007', 'D', 10,
            'c0000000-0000-0000-0000-000000000001', 'e0000000-0000-0000-0000-000000000001' FROM docs d WHERE k='bad1'$q$, 'ERP-FI-003');
SELECT pg_temp.expect_error('Recon account only via partner line',
  $q$SELECT pg_temp.jv('2026-12-06', '[{"acct":"500100","dc":"D","amt":10},{"acct":"200100","dc":"C","amt":10}]')$q$, 'ERP-FI-005');
INSERT INTO docs SELECT 'oct', pg_temp.jv('2026-10-15', '[{"acct":"500100","dc":"D","amt":10},{"acct":"100100","dc":"C","amt":10}]');
SELECT pg_temp.expect_error('Closed period refused', format('SELECT erp.submit_journal(%L)', (SELECT id FROM docs WHERE k='oct')), 'ERP-FI-021');

-- Vendor line + threshold
INSERT INTO docs SELECT 'big', pg_temp.jv('2026-12-08', '[{"acct":"500100","dc":"D","amt":600000},{"acct":"200100","dc":"C","amt":600000,"bp":"20000000-0000-0000-0000-000000000001","role":"vendor","due":"2027-01-07"}]');
SELECT submit_journal(id) FROM docs WHERE k='big';
SELECT pg_temp.as_user('30000000-0000-0000-0000-000000000002');
SELECT pg_temp.expect_error('Above threshold needs Finance Manager', format('SELECT erp.approve_journal(%L)', (SELECT id FROM docs WHERE k='big')), 'ERP-WF-005');
SELECT pg_temp.as_user('30000000-0000-0000-0000-000000000003');
SELECT pg_temp.check('Gap-free after failed approval', approve_journal(id) = 'JV/XYZL/2026-27/000002', 'second JV number') FROM docs WHERE k='big';
SELECT pg_temp.check('Vendor ledger shows liability', (SELECT running_inr FROM v_bp_ledger WHERE bp_code='V0001') = -600000, 'vendor running balance');

-- Immutability and reversal
SELECT pg_temp.expect_error('Posted header cannot change', format('UPDATE erp.journal_header SET header_text = %L WHERE doc_id = %L', 'x', (SELECT id FROM docs WHERE k='jv1')), 'ERP-FI-012');
SELECT pg_temp.expect_error('Posted line cannot change', format('UPDATE erp.journal_line SET amount_doc = 1 WHERE doc_id = %L', (SELECT id FROM docs WHERE k='jv1')), 'ERP-FI-012');
SELECT pg_temp.as_user('30000000-0000-0000-0000-000000000002');
SELECT pg_temp.check('Reversal posts as RV', reverse_journal(id, '2026-12-10') = 'RV/XYZL/2026-27/000001', 'RV number') FROM docs WHERE k='jv1';
SELECT pg_temp.expect_error('Second reversal refused', format('SELECT erp.reverse_journal(%L, %L)', (SELECT id FROM docs WHERE k='jv1'), '2026-12-10'), 'ERP-FI-031');
SELECT pg_temp.check('Rent nets to 600000 after reversal', (SELECT balance_inr FROM v_trial_balance WHERE account_code='500100') = 600000, 'rent balance');
SELECT pg_temp.check('Trial balance balances (INR)', (SELECT sum(balance_inr) FROM v_trial_balance) = 0, 'TB INR');
SELECT pg_temp.check('Trial balance balances (USD)', (SELECT sum(balance_group) FROM v_trial_balance) = 0, 'TB USD');

-- Foreign-currency document
SELECT pg_temp.as_user('30000000-0000-0000-0000-000000000001');
INSERT INTO docs SELECT 'usd', pg_temp.jv('2026-12-12', '[{"acct":"500100","dc":"D","amt":1000},{"acct":"100100","dc":"C","amt":1000}]', 'USD');
SELECT submit_journal(id) FROM docs WHERE k='usd';
SELECT pg_temp.as_user('30000000-0000-0000-0000-000000000002');
SELECT approve_journal(id) FROM docs WHERE k='usd';
SELECT pg_temp.check('USD doc converts to INR at M rate', (SELECT amount_local FROM journal_line WHERE doc_id=(SELECT id FROM docs WHERE k='usd') AND line_no=1) = 85000, 'INR amount');

-- Period reopen rules
SELECT pg_temp.as_user('30000000-0000-0000-0000-000000000004');
SELECT set_period('b0000000-0000-0000-0000-000000000001', 2026::smallint, 9::smallint, 'finance', false);
SELECT pg_temp.expect_error('Only Super Admin reopens', $q$SELECT erp.set_period('b0000000-0000-0000-0000-000000000001', 2026::smallint, 9::smallint, 'finance', true, 'fix')$q$, 'ERP-PER-001');
SELECT pg_temp.as_user('30000000-0000-0000-0000-000000000005');
SELECT pg_temp.expect_error('Reopen needs a reason', $q$SELECT erp.set_period('b0000000-0000-0000-0000-000000000001', 2026::smallint, 9::smallint, 'finance', true)$q$, 'ERP-PER-002');
SELECT set_period('b0000000-0000-0000-0000-000000000001', 2026::smallint, 9::smallint, 'finance', true, 'late bank charges');
SELECT pg_temp.check('Reopen reason in audit trail', EXISTS (SELECT 1 FROM audit_event WHERE table_name='period_status' AND reason='late bank charges'), 'audit reason');

-- Audit trail
SELECT pg_temp.check('Audit chain intact', verify_audit_chain('a0000000-0000-0000-0000-000000000001') IS NULL,
       (SELECT count(*) || ' events' FROM audit_event));
SELECT pg_temp.check('Post recorded as action', EXISTS (SELECT 1 FROM audit_event WHERE table_name='journal_header' AND action='posted'), 'posted action');
SELECT pg_temp.expect_error('App login cannot alter audit', 'UPDATE erp.audit_event SET action = ''x''', 'permission denied');

-- Org validation
SELECT pg_temp.expect_error('GSTIN must carry LE PAN',
  $q$INSERT INTO erp.business_place (tenant_id, le_id, code, gstin, name) VALUES (erp.current_tenant(), 'b0000000-0000-0000-0000-000000000001', 'BAD', '09ABCDE1234F1Z5', 'x')$q$, 'ERP-ORG-001');

-- Independent rollout tenant: standard numbering + isolation
SELECT set_config('app.tenant_id', 'a0000000-0000-0000-0000-000000000002', false);
SELECT pg_temp.check('Other tenant sees no ABG data', (SELECT count(*) FROM journal_header) = 0 AND (SELECT count(*) FROM gl_account) = 0, 'RLS');
INSERT INTO tenant VALUES ('a0000000-0000-0000-0000-000000000002', 'SOLO', 'Solo Mills (synthetic)', 'INR');
INSERT INTO legal_entity (le_id, tenant_id, code, short_code, name, pan, independent_rollout) VALUES
 ('b0000000-0000-0000-0000-000000000009','a0000000-0000-0000-0000-000000000002','SOLO','SO','Solo Mills Pvt Ltd','SOLPM9999Z', true);
SELECT pg_temp.check('Independent rollout uses standard series',
  next_doc_number('a0000000-0000-0000-0000-000000000002','b0000000-0000-0000-0000-000000000009',2026::smallint,'JV') = 'JV/2026-27/000001', 'standard series');
SELECT pg_temp.expect_error('Cannot write into another tenant',
  $q$INSERT INTO erp.segment (tenant_id, code, name, description) VALUES ('a0000000-0000-0000-0000-000000000001', 'X', 'x', 'Test definition')$q$, 'row-level security');

RESET ROLE;
\echo
SELECT n, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result, test, left(detail, 70) AS detail FROM results ORDER BY n;
SELECT count(*) FILTER (WHERE ok) || ' of ' || count(*) || ' checks pass' AS summary FROM results;
