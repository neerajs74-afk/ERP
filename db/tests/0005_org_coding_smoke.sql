-- Smoke test for 0005: structured org codes, unit and product segments, plant profit centres,
-- cost centre catalogue and generator. Run after 0001-0005 and seed/0001_synthetic_abg.sql.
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

-- Second synthetic tenant with structured codes (set up as owner)
INSERT INTO tenant (tenant_id, code, name, group_currency)
VALUES ('a0000000-0000-0000-0000-000000000009', 'STR', 'Structured test group (synthetic)', 'INR');
INSERT INTO legal_entity (le_id, tenant_id, code, short_code, name, pan) VALUES
 ('b9000000-0000-0000-0000-000000000001','a0000000-0000-0000-0000-000000000009','XYOL','XY','XY Oils Ltd (synthetic)','XYOPL1111A'),
 ('b9000000-0000-0000-0000-000000000002','a0000000-0000-0000-0000-000000000009','QRTL','QR','QR Trading Ltd (synthetic)','QRTPL2222B');
INSERT INTO business_place (bplace_id, tenant_id, le_id, code, gstin, name, sap_code, tds_section) VALUES
 ('c9000000-0000-0000-0000-000000000001','a0000000-0000-0000-0000-000000000009','b9000000-0000-0000-0000-000000000001','XY-UP','09XYOPL1111A1Z1','XY Uttar Pradesh','XY01','XY01');
INSERT INTO app_user (user_id, tenant_id, email, display_name) VALUES
 ('39000000-0000-0000-0000-000000000001','a0000000-0000-0000-0000-000000000009','admin@str.test','Str Admin'),
 ('39000000-0000-0000-0000-000000000002','a0000000-0000-0000-0000-000000000009','clerk@str.test','Str Clerk');
INSERT INTO user_le_role VALUES
 ('a0000000-0000-0000-0000-000000000009','39000000-0000-0000-0000-000000000001','b9000000-0000-0000-0000-000000000001','finance_controller'),
 ('a0000000-0000-0000-0000-000000000009','39000000-0000-0000-0000-000000000002','b9000000-0000-0000-0000-000000000001','viewer');

SET ROLE erp_app;
SELECT set_config('app.tenant_id', 'a0000000-0000-0000-0000-000000000009', false);
SELECT set_config('app.user_id', '39000000-0000-0000-0000-000000000001', false);
\set LE '''b9000000-0000-0000-0000-000000000001'''
\set LE2 '''b9000000-0000-0000-0000-000000000002'''
\set BP '''c9000000-0000-0000-0000-000000000001'''

SELECT pg_temp.check('New tenant gets the default cost centre departments',
  (SELECT count(*) FROM cc_department) = 12, (SELECT count(*) || ' departments' FROM cc_department));

SELECT pg_temp.expect_error('Every LE needs a short code',
  $q$INSERT INTO erp.legal_entity (tenant_id, code, name, pan) VALUES (erp.current_tenant(), 'NOSC', 'No short code', 'NOSPL3333C')$q$, 'short_code');
SELECT pg_temp.expect_error('Plant code must be two digits + short code',
  format($q$INSERT INTO erp.plant (tenant_id, le_id, bplace_id, code, name) VALUES (erp.current_tenant(), %L, %L, '01AB', 'Wrong')$q$, :LE, :BP), 'ERP-ORG-002');
INSERT INTO plant (plant_id, tenant_id, le_id, bplace_id, code, name, function)
VALUES ('c9100000-0000-0000-0000-000000000001', current_tenant(), :LE, :BP, '01XY', 'Crushing plant', 'COF');
INSERT INTO plant (plant_id, tenant_id, le_id, bplace_id, code, name, function)
VALUES ('c9100000-0000-0000-0000-000000000002', current_tenant(), :LE, :BP, '02XY', 'Packing plant', 'PKG');
SELECT pg_temp.check('Plant 01XY accepted with function', (SELECT function::text FROM plant WHERE code = '01XY') = 'COF', 'COF');

SELECT pg_temp.expect_error('Segment code is one letter',
  $q$INSERT INTO erp.segment (tenant_id, code, name, description) VALUES (erp.current_tenant(), 'PROD', 'Production', 'Test definition')$q$, 'ERP-ORG-003');
INSERT INTO segment (segment_id, tenant_id, code, name, kind, description) VALUES
 ('d9000000-0000-0000-0000-000000000001', current_tenant(), 'P', 'Production & processing', 'unit', 'Test definition'),
 ('d9000000-0000-0000-0000-000000000002', current_tenant(), 'K', 'Packaging', 'unit', 'Test definition'),
 ('d9000000-0000-0000-0000-000000000003', current_tenant(), 'E', 'Edible oil', 'product', 'Test definition');

SELECT pg_temp.expect_error('Main segment must be a unit segment',
  $q$INSERT INTO erp.profit_centre (tenant_id, segment_id, product_segment_id, plant_id, code, name, description)
     VALUES (erp.current_tenant(), 'd9000000-0000-0000-0000-000000000003', 'd9000000-0000-0000-0000-000000000003', 'c9100000-0000-0000-0000-000000000001', '01XYEE', 'x', 'Test definition')$q$, 'ERP-ORG-005');
SELECT pg_temp.expect_error('Product segment must be a product segment',
  $q$INSERT INTO erp.profit_centre (tenant_id, segment_id, product_segment_id, plant_id, code, name, description)
     VALUES (erp.current_tenant(), 'd9000000-0000-0000-0000-000000000001', 'd9000000-0000-0000-0000-000000000002', 'c9100000-0000-0000-0000-000000000001', '01XYPK', 'x', 'Test definition')$q$, 'ERP-ORG-006');
SELECT pg_temp.expect_error('Structured PC needs plant and product segment',
  $q$INSERT INTO erp.profit_centre (tenant_id, segment_id, code, name, description)
     VALUES (erp.current_tenant(), 'd9000000-0000-0000-0000-000000000001', 'PE', 'x', 'Test definition')$q$, 'ERP-ORG-007');
SELECT pg_temp.expect_error('PC code must be plant + unit + product',
  $q$INSERT INTO erp.profit_centre (tenant_id, segment_id, product_segment_id, plant_id, code, name, description)
     VALUES (erp.current_tenant(), 'd9000000-0000-0000-0000-000000000001', 'd9000000-0000-0000-0000-000000000003', 'c9100000-0000-0000-0000-000000000001', 'XXPE', 'x', 'Test definition')$q$, 'ERP-ORG-008');
INSERT INTO profit_centre (pc_id, tenant_id, segment_id, product_segment_id, plant_id, code, name, description) VALUES
 ('e9000000-0000-0000-0000-000000000001', current_tenant(), 'd9000000-0000-0000-0000-000000000001', 'd9000000-0000-0000-0000-000000000003', 'c9100000-0000-0000-0000-000000000001', '01XYPE', 'Crushing - edible oil', 'Test definition'),
 ('e9000000-0000-0000-0000-000000000002', current_tenant(), 'd9000000-0000-0000-0000-000000000002', 'd9000000-0000-0000-0000-000000000003', 'c9100000-0000-0000-0000-000000000002', '02XYKE', 'Packaging - edible oil', 'Test definition');
SELECT pg_temp.check('Plant PC assigned to the plant''s LE automatically',
  (SELECT array_agg(le_id) FROM profit_centre_le WHERE pc_id = 'e9000000-0000-0000-0000-000000000001') = ARRAY[:LE::uuid], 'one LE');
SELECT pg_temp.expect_error('Plant PC cannot be used in another LE',
  format($q$INSERT INTO erp.profit_centre_le VALUES (erp.current_tenant(), 'e9000000-0000-0000-0000-000000000001', %L)$q$, :LE2), 'ERP-ORG-010');
SELECT pg_temp.expect_error('Segment kind fixed once used',
  $q$UPDATE erp.segment SET kind = 'product' WHERE code = 'P'$q$, 'ERP-ORG-004');

SELECT pg_temp.expect_error('CC code must be PC + letter + two digits',
  format($q$INSERT INTO erp.cost_centre (tenant_id, le_id, pc_id, code, name) VALUES (erp.current_tenant(), %L, 'e9000000-0000-0000-0000-000000000001', 'ADMIN', 'x')$q$, :LE), 'ERP-ORG-011');
SELECT pg_temp.expect_error('CC department must be in the catalogue',
  format($q$INSERT INTO erp.cost_centre (tenant_id, le_id, pc_id, code, name) VALUES (erp.current_tenant(), %L, 'e9000000-0000-0000-0000-000000000001', '01XYPEZ01', 'x')$q$, :LE), 'ERP-ORG-012');
INSERT INTO cc_template (tenant_id, letter, num, name, unit_segments, description) VALUES
 (current_tenant(), 'A', '01', 'General admin', NULL, 'Test definition'),
 (current_tenant(), 'A', '02', 'Security', NULL, 'Test definition'),
 (current_tenant(), 'D', '01', 'Accounts', NULL, 'Test definition'),
 (current_tenant(), 'K', '01', 'Packing line', ARRAY['K'], 'Test definition');
INSERT INTO cost_centre (tenant_id, le_id, pc_id, code, name) VALUES (current_tenant(), :LE, 'e9000000-0000-0000-0000-000000000001', '01XYPEA01', 'General admin');
SELECT pg_temp.check('CC department and number derived from code',
  (SELECT dept_letter || template_num FROM cost_centre WHERE code = '01XYPEA01') = 'A01', 'A01');

SELECT pg_temp.check('No departments at the plant: nothing suggested',
  (SELECT count(*) FROM cc_suggestions('e9000000-0000-0000-0000-000000000001')) = 0, 'plant departments empty');
INSERT INTO plant_department (tenant_id, plant_id, letter)
SELECT current_tenant(), plant_id, x FROM plant, unnest(ARRAY['A','D','K']) x WHERE code IN ('01XY', '02XY');
SELECT pg_temp.check('Generator makes missing catalogue CCs for the unit segment',
  generate_cost_centres('e9000000-0000-0000-0000-000000000001') = 2,
  '2 made');
SELECT pg_temp.check('Generator is repeatable', generate_cost_centres('e9000000-0000-0000-0000-000000000001') = 0, 'nothing new');
SELECT pg_temp.check('Packaging PC gets the packaging template too',
  generate_cost_centres('e9000000-0000-0000-0000-000000000002') = 4, '4 made');
SELECT set_config('app.user_id', '39000000-0000-0000-0000-000000000002', false);
SELECT pg_temp.expect_error('Generator needs master.manage',
  $q$SELECT erp.generate_cost_centres('e9000000-0000-0000-0000-000000000001')$q$, 'ERP-ORG-015');

-- Seed tenant: product segment derives onto lines; PC segments freeze once used
SELECT set_config('app.tenant_id', 'a0000000-0000-0000-0000-000000000001', false);
SELECT set_config('app.user_id', '30000000-0000-0000-0000-000000000001', false);
INSERT INTO journal_header (doc_id, tenant_id, le_id, doc_type, doc_date, posting_date, doc_currency, created_by)
VALUES ('99000000-0000-0000-0000-000000000001', current_tenant(), 'b0000000-0000-0000-0000-000000000001', 'JV', '2026-12-10', '2026-12-10', 'INR', current_app_user());
INSERT INTO journal_line (tenant_id, doc_id, line_no, le_id, account_id, dc, amount_doc, bplace_id, pc_id)
SELECT current_tenant(), '99000000-0000-0000-0000-000000000001', 1, 'b0000000-0000-0000-0000-000000000001', account_id, 'D', 100,
       'c0000000-0000-0000-0000-000000000001', 'e0000000-0000-0000-0000-000000000003'
  FROM gl_account WHERE code = '100100';
SELECT pg_temp.check('Line carries unit and product segment from the PC',
  (SELECT segment_id = 'd0000000-0000-0000-0000-000000000003' AND product_segment_id = 'd0000000-0000-0000-0000-000000000013'
     FROM journal_line WHERE doc_id = '99000000-0000-0000-0000-000000000001'), 'A + C');
SELECT pg_temp.expect_error('PC segments fixed once it has postings',
  $q$UPDATE erp.profit_centre SET product_segment_id = 'd0000000-0000-0000-0000-000000000011', code = '03XZAE' WHERE code = '03XZAC'$q$, 'ERP-ORG-009');
SELECT pg_temp.check('Unit and product segment may share a letter',
  (SELECT count(*) FROM segment WHERE code = 'A') = 2, 'A admin / A agri');

SELECT pg_temp.check('Audit chain intact (seed tenant)', verify_audit_chain(current_tenant()) IS NULL, 'ok');
SELECT set_config('app.tenant_id', 'a0000000-0000-0000-0000-000000000009', false);
SELECT pg_temp.check('Audit chain intact (structured tenant)', verify_audit_chain(current_tenant()) IS NULL, (SELECT count(*) || ' events' FROM audit_event));

RESET ROLE;
\echo
SELECT n, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result, test, left(detail, 80) AS detail FROM results ORDER BY n;
SELECT count(*) FILTER (WHERE ok) || ' of ' || count(*) || ' checks pass' AS summary FROM results;
