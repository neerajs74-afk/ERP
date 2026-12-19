-- Smoke test for 0006: posting periods by account type (SAP OB52 standard) and the pair-coded material group.
-- Run after 0001-0006 and seed/0001_synthetic_abg.sql. Runs as erp_app (RLS active).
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
-- a December journal in XYZL: bank against either an expense (GL only) or a vendor (vendor line)
CREATE FUNCTION pg_temp.jv(p_vendor boolean) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE d uuid;
BEGIN
  INSERT INTO erp.journal_header (tenant_id, le_id, doc_type, doc_date, posting_date, doc_currency, created_by)
  VALUES (erp.current_tenant(), 'b0000000-0000-0000-0000-000000000001', 'JV', '2026-12-15', '2026-12-15', 'INR', erp.current_app_user())
  RETURNING doc_id INTO d;
  INSERT INTO erp.journal_line (tenant_id, doc_id, line_no, le_id, account_id, dc, amount_doc, bplace_id, pc_id, cc_id, bp_id, bp_role, due_date)
  SELECT erp.current_tenant(), d, 1, 'b0000000-0000-0000-0000-000000000001', a.account_id, 'D', 100,
         'c0000000-0000-0000-0000-000000000001', 'e0000000-0000-0000-0000-000000000003',
         CASE WHEN p_vendor THEN NULL ELSE 'f0000000-0000-0000-0000-000000000001'::uuid END,
         CASE WHEN p_vendor THEN (SELECT bp_id FROM erp.business_partner WHERE code = 'V0001') END,
         CASE WHEN p_vendor THEN 'vendor'::erp.bp_role END,
         CASE WHEN p_vendor THEN DATE '2027-01-15' END
    FROM erp.gl_account a WHERE a.code = CASE WHEN p_vendor THEN '200100' ELSE '500300' END;
  INSERT INTO erp.journal_line (tenant_id, doc_id, line_no, le_id, account_id, dc, amount_doc, bplace_id, pc_id)
  SELECT erp.current_tenant(), d, 2, 'b0000000-0000-0000-0000-000000000001', a.account_id, 'C', 100,
         'c0000000-0000-0000-0000-000000000001', 'e0000000-0000-0000-0000-000000000003'
    FROM erp.gl_account a WHERE a.code = '100100';
  RETURN d;
END $$;


SET ROLE erp_app;
SELECT set_config('app.tenant_id', 'a0000000-0000-0000-0000-000000000001', false);
\set LE '''b0000000-0000-0000-0000-000000000001'''
\set MAKER '''30000000-0000-0000-0000-000000000001'''
\set FC '''30000000-0000-0000-0000-000000000004'''

-- ---------------------------------------------------------------- periods by account type
SELECT set_config('app.user_id', :FC, false);
SELECT set_period(:LE, 2026::smallint, 9::smallint, 'finance', false, NULL, 'K');
SELECT pg_temp.check('Vendor entry created beside +', (SELECT count(*) FROM period_status WHERE le_id = :LE AND period = 9 AND role_group = 'finance') = 2
  AND (SELECT NOT is_open FROM period_status WHERE le_id = :LE AND period = 9 AND role_group = 'finance' AND account_type = 'K'), '+ open, K closed');

SELECT set_config('app.user_id', :MAKER, false);
SELECT submit_journal(pg_temp.jv(false));
SELECT pg_temp.check('GL-only journal still posts while vendors are closed',
  EXISTS (SELECT 1 FROM journal_header WHERE status = 'submitted' AND posting_date = '2026-12-15'), 'submitted');
SELECT pg_temp.expect_error('Vendor line refused while vendors are closed',
  format('SELECT erp.submit_journal(%L)', pg_temp.jv(true)), 'ERP-FI-022');

SELECT set_config('app.user_id', :MAKER, false);
SELECT pg_temp.expect_error('Only period.manage may change entries',
  format('SELECT erp.set_period(%L, 2026::smallint, 9::smallint, ''finance'', false, NULL, ''S'')', :LE), 'ERP-PER-003');

SELECT set_config('app.user_id', :FC, false);
SELECT pg_temp.expect_error('Reopening a closed vendor entry needs period.reopen',
  format('SELECT erp.set_period(%L, 2026::smallint, 9::smallint, ''finance'', true, ''late bill'', ''K'')', :LE), 'ERP-PER-001');
SELECT clear_period_entry(:LE, 2026::smallint, 9::smallint, 'finance', 'K');
SELECT pg_temp.check('Removing the entry returns vendors to +', NOT EXISTS (SELECT 1 FROM period_status WHERE le_id = :LE AND period = 9 AND account_type = 'K'), 'K removed');
SELECT pg_temp.expect_error('The + entry cannot be removed',
  format('SELECT erp.clear_period_entry(%L, 2026::smallint, 9::smallint, ''finance'', ''+'')', :LE), 'ERP-PER-005');

SELECT set_config('app.user_id', :MAKER, false);
CREATE TEMP TABLE v_doc AS SELECT pg_temp.jv(true) AS d;
SELECT submit_journal(d) FROM v_doc;
SELECT pg_temp.check('Vendor line posts once vendors follow + again',
  (SELECT status = 'submitted' FROM journal_header WHERE doc_id = (SELECT d FROM v_doc)), 'submitted');

-- an open specific entry does not override a closed +
SELECT set_config('app.user_id', :FC, false);
SELECT set_period(:LE, 2026::smallint, 9::smallint, 'finance', true, NULL, 'S');
SELECT set_period(:LE, 2026::smallint, 9::smallint, 'finance', false);
SELECT set_config('app.user_id', :MAKER, false);
SELECT pg_temp.expect_error('+ closed blocks every account type',
  format('SELECT erp.submit_journal(%L)', pg_temp.jv(false)), 'ERP-FI-021');

-- ---------------------------------------------------------------- pair-coded material group
SELECT pg_temp.check('Default scheme has four positions, numeric and letter in turn',
  (SELECT string_agg(position || char_class, ',' ORDER BY position) FROM code_dimension WHERE scheme = 'MATGRP') = '1numeric,2letter,3numeric,4letter', 'MATGRP');
SELECT pg_temp.check('Seed groups named from their pairs',
  (SELECT name FROM material_group WHERE code = '01MU51PB') = 'Edible oil / Mustard / 1 litre / Pouch', '01MU51PB');
SELECT pg_temp.expect_error('Numeric position refuses letters',
  $q$INSERT INTO erp.code_value (tenant_id, scheme, position, code, name) VALUES (erp.current_tenant(), 'MATGRP', 3, 'AB', 'x')$q$, 'ERP-MAT-001');
SELECT pg_temp.expect_error('Letter position refuses digits',
  $q$INSERT INTO erp.code_value (tenant_id, scheme, position, code, name) VALUES (erp.current_tenant(), 'MATGRP', 2, '12', 'x')$q$, 'ERP-MAT-002');
SELECT pg_temp.expect_error('A pair belongs to one table only (pair 1 <> pair 3)',
  $q$INSERT INTO erp.code_value (tenant_id, scheme, position, code, name) VALUES (erp.current_tenant(), 'MATGRP', 3, '01', '1 kg')$q$, 'code_value_tenant_id_scheme_code_key');
SELECT pg_temp.expect_error('Group code needs the right length',
  $q$INSERT INTO erp.material_group (tenant_id, code, name) VALUES (erp.current_tenant(), '01MU51', '')$q$, 'ERP-MAT-006');
SELECT pg_temp.expect_error('Unknown pair refused',
  $q$INSERT INTO erp.material_group (tenant_id, code, name) VALUES (erp.current_tenant(), '01MU52PB', '')$q$, 'ERP-MAT-007');
SELECT pg_temp.expect_error('A pair in the wrong position is refused',
  $q$INSERT INTO erp.material_group (tenant_id, code, name) VALUES (erp.current_tenant(), '51MU01PB', '')$q$, 'ERP-MAT-008');
UPDATE code_value SET active = false WHERE scheme = 'MATGRP' AND code = 'TN';
SELECT pg_temp.expect_error('Inactive pair refused for new groups',
  $q$INSERT INTO erp.material_group (tenant_id, code, name) VALUES (erp.current_tenant(), '02SO90TN', '')$q$, 'ERP-MAT-009');
SELECT pg_temp.expect_error('Pair codes cannot be renamed',
  $q$UPDATE erp.code_value SET code = 'TX' WHERE scheme = 'MATGRP' AND code = 'TN'$q$, 'ERP-MAT-003');
INSERT INTO material_group (tenant_id, code, name) VALUES (current_tenant(), '03SO90TK', 'Soybean cake bulk');
SELECT pg_temp.check('Given names are kept', (SELECT name FROM material_group WHERE code = '03SO90TK') = 'Soybean cake bulk', 'kept');
SELECT pg_temp.check('Any pair tells its table',
  (SELECT string_agg(d.name, ',' ORDER BY v.code) FROM code_value v JOIN code_dimension d USING (tenant_id, scheme, position)
    WHERE v.code IN ('MU', '60')) = 'Packing size,Base material', '60 → packing size, MU → base material');
SELECT pg_temp.expect_error('Positions are added in order',
  $q$INSERT INTO erp.code_dimension (tenant_id, scheme, position, name) VALUES (erp.current_tenant(), 'MATGRP', 6, 'Brand')$q$, 'ERP-MAT-004');

SELECT pg_temp.check('Audit chain intact', verify_audit_chain(current_tenant()) IS NULL, (SELECT count(*) || ' events' FROM audit_event));

RESET ROLE;
\echo
SELECT n, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result, test, left(detail, 80) AS detail FROM results ORDER BY n;
SELECT count(*) FILTER (WHERE ok) || ' of ' || count(*) || ' checks pass' AS summary FROM results;
