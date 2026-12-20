-- Smoke test for 0008: organisation master details, one profit centre per plant, activate / deactivate, safe delete.
-- Run after 0001-0008 and seed/0001_synthetic_abg.sql. Runs as erp_app (RLS active).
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
-- a draft December JV in XYZL on the given profit centre
CREATE FUNCTION pg_temp.jv(p_pc uuid, p_cc uuid) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE d uuid;
BEGIN
  INSERT INTO erp.journal_header (tenant_id, le_id, doc_type, doc_date, posting_date, doc_currency, created_by)
  VALUES (erp.current_tenant(), 'b0000000-0000-0000-0000-000000000001', 'JV', '2026-12-15', '2026-12-15', 'INR', erp.current_app_user())
  RETURNING doc_id INTO d;
  INSERT INTO erp.journal_line (tenant_id, doc_id, line_no, le_id, account_id, dc, amount_doc, bplace_id, pc_id, cc_id)
  SELECT erp.current_tenant(), d, 1, 'b0000000-0000-0000-0000-000000000001', account_id, 'D', 100, 'c0000000-0000-0000-0000-000000000001', p_pc, p_cc
    FROM erp.gl_account WHERE code = '500300';
  INSERT INTO erp.journal_line (tenant_id, doc_id, line_no, le_id, account_id, dc, amount_doc, bplace_id, pc_id)
  SELECT erp.current_tenant(), d, 2, 'b0000000-0000-0000-0000-000000000001', account_id, 'C', 100, 'c0000000-0000-0000-0000-000000000001', p_pc
    FROM erp.gl_account WHERE code = '100100';
  RETURN d;
END $$;

SET ROLE erp_app;
SELECT set_config('app.tenant_id', 'a0000000-0000-0000-0000-000000000001', false);
SELECT set_config('app.user_id', '30000000-0000-0000-0000-000000000004', false);
\set XZ '''b0000000-0000-0000-0000-000000000001'''
\set UP '''c0000000-0000-0000-0000-000000000001'''

-- ---------------------------------------------------------------- details
SELECT pg_temp.check('LE carries registration, TAN, addresses and contact',
  (SELECT registration_no = 'U10402UP2012PLC054321' AND tan = 'LKNX12345A' AND reg_address_id IS NOT NULL AND corp_address_id IS NOT NULL AND contact_email = 'cs@xyz.test'
     FROM legal_entity WHERE code = 'XYZL'), 'XYZL');
SELECT pg_temp.expect_error('CIN format checked for companies',
  $q$UPDATE erp.legal_entity SET registration_no = 'U1234UP2012PLC0543' WHERE code = 'XYZL'$q$, 'le_registration_no_check');
SELECT pg_temp.expect_error('LLPIN format checked for LLPs',
  $q$UPDATE erp.legal_entity SET entity_type = 'llp', registration_no = 'AB-1234' WHERE code = 'XYZL'$q$, 'le_registration_no_check');
SELECT pg_temp.expect_error('TAN format checked',
  $q$UPDATE erp.legal_entity SET tan = 'LKN12345A' WHERE code = 'XYZL'$q$, 'legal_entity_tan_check');
SELECT pg_temp.expect_error('Indian address needs a state and 6-digit PIN',
  $q$INSERT INTO erp.address (tenant_id, line1, city, state_code, pin) VALUES (erp.current_tenant(), '1 Some Road', 'Mathura', '09', '28100')$q$, 'address_check');
INSERT INTO address (address_id, tenant_id, line1, city, region, country, pin) VALUES ('a1000000-0000-0000-0000-000000000099', current_tenant(), '10 Harbour St', 'Singapore', NULL, 'SG', '049315');
SELECT pg_temp.check('Foreign address without Indian state accepted', EXISTS (SELECT 1 FROM address WHERE country = 'SG'), 'SG');
SELECT pg_temp.expect_error('GSTIN address must be in the GSTIN state',
  $q$UPDATE erp.business_place SET address_id = 'a1000000-0000-0000-0000-000000000003' WHERE code = 'XYZ-UP'$q$, 'ERP-ORG-020');
SELECT pg_temp.expect_error('Plant address must be in its GSTIN state',
  $q$UPDATE erp.plant SET address_id = 'a1000000-0000-0000-0000-000000000004' WHERE code = '01XZ'$q$, 'ERP-ORG-020');
SELECT pg_temp.check('Segments and product groups carry a definition',
  (SELECT count(*) FROM segment WHERE description IS NOT NULL) = 7, '7 defined');

-- ---------------------------------------------------------------- one profit centre per line of business at a plant (0016)
SELECT pg_temp.expect_error('A plant has one profit centre per segment and product group',
  $q$INSERT INTO erp.profit_centre (tenant_id, segment_id, product_segment_id, plant_id, code, name, description)
     SELECT erp.current_tenant(), segment_id, product_segment_id, plant_id, '01XZPE', 'x', 'Test definition' FROM erp.profit_centre WHERE code = '01XZPE'$q$, 'duplicate key');
SELECT pg_temp.check('Every plant has exactly one primary profit centre',
  (SELECT bool_and(n = 1) FROM (SELECT count(*) FILTER (WHERE is_primary) n FROM profit_centre GROUP BY plant_id) x), 'one primary each');

-- ---------------------------------------------------------------- activate / deactivate
INSERT INTO plant (plant_id, tenant_id, le_id, bplace_id, code, name, function) VALUES ('c1000000-0000-0000-0000-000000000009', current_tenant(), :XZ, :UP, '09XZ', 'Spare depot', 'CNF');
SELECT pg_temp.expect_error('A segment used by active profit centres cannot be deactivated (0017)',
  $q$UPDATE erp.segment SET active = false WHERE code = 'T' AND kind = 'unit'$q$, 'ERP-ORG-047');
INSERT INTO segment (segment_id, tenant_id, kind, code, name, description, active)
  VALUES ('d0000000-0000-0000-0000-000000000099', current_tenant(), 'unit', 'W', 'Spare', 'Unused test segment', false);
SELECT pg_temp.expect_error('Inactive segment cannot start a profit centre',
  $q$INSERT INTO erp.profit_centre (tenant_id, segment_id, product_segment_id, plant_id, code, name, description)
     VALUES (erp.current_tenant(), 'd0000000-0000-0000-0000-000000000099', 'd0000000-0000-0000-0000-000000000012', 'c1000000-0000-0000-0000-000000000009', '09XZWA', 'x', 'Test definition')$q$, 'ERP-ORG-021');
RESET ROLE; DELETE FROM segment WHERE code = 'W'; SET ROLE erp_app;   -- test housekeeping (the app login cannot delete masters)
UPDATE plant SET active = false WHERE code = '09XZ';
SELECT pg_temp.expect_error('Inactive plant cannot adopt a profit centre',
  $q$INSERT INTO erp.profit_centre (tenant_id, segment_id, product_segment_id, plant_id, code, name, description)
     VALUES (erp.current_tenant(), 'd0000000-0000-0000-0000-000000000002', 'd0000000-0000-0000-0000-000000000012', 'c1000000-0000-0000-0000-000000000009', '09XZTA', 'x', 'Test definition')$q$, 'ERP-ORG-022');
SELECT pg_temp.expect_error('Inactive plant cannot get materials',
  $q$INSERT INTO erp.material_plant (tenant_id, material_id, plant_id, price_control) SELECT erp.current_tenant(), material_id, 'c1000000-0000-0000-0000-000000000009', 'V' FROM erp.material WHERE code = '1000000000'$q$, 'ERP-ORG-022');
UPDATE plant SET active = true WHERE code = '09XZ';
INSERT INTO profit_centre (pc_id, tenant_id, segment_id, product_segment_id, plant_id, code, name, description)
VALUES ('e0000000-0000-0000-0000-000000000009', current_tenant(), 'd0000000-0000-0000-0000-000000000002', 'd0000000-0000-0000-0000-000000000012', 'c1000000-0000-0000-0000-000000000009', '09XZTA', 'Spare depot - trading', 'Test definition');
UPDATE profit_centre SET blocked = true WHERE code = '09XZTA';
SELECT pg_temp.expect_error('Inactive profit centre takes no new cost centres',
  $q$INSERT INTO erp.cost_centre (tenant_id, le_id, pc_id, code, name) VALUES (erp.current_tenant(), 'b0000000-0000-0000-0000-000000000001', 'e0000000-0000-0000-0000-000000000009', '09XZTAA01', 'x')$q$, 'ERP-ORG-023');
UPDATE profit_centre SET blocked = false WHERE code = '09XZTA';

-- postings: inactive plant behind the profit centre blocks submit; inactive LE blocks new journals
SELECT set_config('app.user_id', '30000000-0000-0000-0000-000000000001', false);
CREATE TEMP TABLE d AS SELECT pg_temp.jv('e0000000-0000-0000-0000-000000000003', 'f0000000-0000-0000-0000-000000000001') AS id;
SELECT set_config('app.user_id', '30000000-0000-0000-0000-000000000004', false);
-- open items: a draft on 03XZAC stops the plant (and the entity) from being deactivated (0018)
SELECT pg_temp.expect_error('A plant with unposted documents cannot be deactivated',
  $q$UPDATE erp.plant SET active = false WHERE code = '03XZ'$q$, 'ERP-ORG-053');
SELECT pg_temp.expect_error('A legal entity with unposted documents cannot be deactivated',
  $q$UPDATE erp.legal_entity SET active = false WHERE code = 'XYZL'$q$, 'ERP-ORG-053');
-- posting checks still guard master data switched off outside these rules (simulated without triggers)
RESET ROLE; SET session_replication_role = replica;
UPDATE plant SET active = false WHERE code = '03XZ';
SET session_replication_role = origin; SET ROLE erp_app;
SELECT set_config('app.user_id', '30000000-0000-0000-0000-000000000001', false);
SELECT pg_temp.expect_error('Inactive plant blocks posting through its profit centre',
  format('SELECT erp.submit_journal(%L)', (SELECT id FROM d)), 'ERP-FI-025');
RESET ROLE; SET session_replication_role = replica;
UPDATE plant SET active = true WHERE code = '03XZ';
UPDATE legal_entity SET active = false WHERE code = 'XYZL';
SET session_replication_role = origin; SET ROLE erp_app;
SELECT pg_temp.expect_error('Inactive LE refuses new journals',
  $q$SELECT pg_temp.jv('e0000000-0000-0000-0000-000000000003', 'f0000000-0000-0000-0000-000000000001')$q$, 'ERP-FI-026');
SELECT pg_temp.expect_error('Inactive LE refuses submitting an existing draft',
  format('SELECT erp.submit_journal(%L)', (SELECT id FROM d)), 'ERP-FI-026');
RESET ROLE; SET session_replication_role = replica;
UPDATE legal_entity SET active = true WHERE code = 'XYZL';
SET session_replication_role = origin; SET ROLE erp_app;
SELECT submit_journal(id) FROM d;
SELECT pg_temp.check('Reactivated LE and plant post again', (SELECT status = 'submitted' FROM journal_header WHERE doc_id = (SELECT id FROM d)), 'submitted');

-- roll-down (0017) on an entity with no open items
SELECT set_config('app.user_id', '30000000-0000-0000-0000-000000000004', false);
UPDATE plant SET active = false WHERE code = '02UV';
SELECT pg_temp.check('Deactivating a plant deactivated its profit centre and cost centres (0017)',
  (SELECT blocked FROM profit_centre WHERE code = '02UVAC') AND NOT EXISTS (SELECT 1 FROM cost_centre WHERE code LIKE '02UVAC%' AND NOT blocked), 'rolled down');
UPDATE plant SET active = true WHERE code = '02UV';
SELECT pg_temp.check('Reactivating the plant leaves its children inactive', (SELECT blocked FROM profit_centre WHERE code = '02UVAC'), 'still inactive');
UPDATE legal_entity SET active = false WHERE code = 'UVWL';
SELECT pg_temp.check('Deactivating the legal entity rolled down to GSTINs, plants, profit centres and cost centres',
  NOT EXISTS (SELECT 1 FROM business_place WHERE le_id = 'b0000000-0000-0000-0000-000000000002' AND active)
  AND NOT EXISTS (SELECT 1 FROM plant WHERE le_id = 'b0000000-0000-0000-0000-000000000002' AND active)
  AND NOT EXISTS (SELECT 1 FROM cost_centre WHERE le_id = 'b0000000-0000-0000-0000-000000000002' AND NOT blocked), 'all inactive');
UPDATE legal_entity SET active = true WHERE code = 'UVWL';
UPDATE business_place SET active = true WHERE le_id = 'b0000000-0000-0000-0000-000000000002';
UPDATE plant SET active = true WHERE le_id = 'b0000000-0000-0000-0000-000000000002';
UPDATE profit_centre SET blocked = false WHERE plant_id IN (SELECT plant_id FROM plant WHERE le_id = 'b0000000-0000-0000-0000-000000000002');
UPDATE cost_centre SET blocked = false WHERE le_id = 'b0000000-0000-0000-0000-000000000002';

-- ---------------------------------------------------------------- safe delete (0017 / 0018: by request and approval)
SELECT set_config('app.user_id', '30000000-0000-0000-0000-000000000004', false);
SELECT pg_temp.expect_error('The app login cannot delete a legal entity directly',
  format('SELECT erp.delete_legal_entity(%L)', :XZ), 'permission denied');
INSERT INTO legal_entity (le_id, tenant_id, code, short_code, name, pan) VALUES ('b0000000-0000-0000-0000-000000000009', current_tenant(), 'NEWL', 'NW', 'New Entity Ltd', 'NEWPL9999N');
SELECT create_fiscal_year(current_tenant(), 'b0000000-0000-0000-0000-000000000009', 2026::smallint);
SELECT set_config('app.user_id', '30000000-0000-0000-0000-000000000006', false);     -- ERP MDM Manager
SELECT pg_temp.expect_error('LE with GSTINs and journals cannot be requested for deletion',
  $q$SELECT erp.request_md_change('legal_entity', 'XYZL', 'delete', 'Test request')$q$, 'ERP-ORG-030');
CREATE TEMP TABLE rq AS SELECT (request_md_change('legal_entity', 'NEWL', 'delete', 'Created by mistake')).request_id AS id;
SELECT set_config('app.user_id', '30000000-0000-0000-0000-000000000007', false);     -- ERP Controller
SELECT decide_md_change((SELECT id FROM rq), true, NULL);
SELECT pg_temp.check('Unused LE deleted with its periods once approved', NOT EXISTS (SELECT 1 FROM legal_entity WHERE code = 'NEWL')
  AND NOT EXISTS (SELECT 1 FROM fiscal_period WHERE le_id = 'b0000000-0000-0000-0000-000000000009'), 'NEWL gone');
SELECT set_config('app.user_id', '30000000-0000-0000-0000-000000000006', false);
SELECT pg_temp.expect_error('Profit centre with cost centres or postings cannot be requested for deletion',
  $q$SELECT erp.request_md_change('profit_centre', '03XZAC', 'delete', 'Test request')$q$, 'ERP-ORG-030');
TRUNCATE rq; INSERT INTO rq SELECT (request_md_change('profit_centre', '09XZTA', 'delete', 'Depot not opening')).request_id;
SELECT set_config('app.user_id', '30000000-0000-0000-0000-000000000007', false);
SELECT decide_md_change((SELECT id FROM rq), true, NULL);
SELECT set_config('app.user_id', '30000000-0000-0000-0000-000000000006', false);
TRUNCATE rq; INSERT INTO rq SELECT (request_md_change('plant', '09XZ', 'delete', 'Depot not opening')).request_id;
SELECT set_config('app.user_id', '30000000-0000-0000-0000-000000000007', false);
SELECT decide_md_change((SELECT id FROM rq), true, NULL);
SELECT pg_temp.check('Unused profit centre and plant deleted', NOT EXISTS (SELECT 1 FROM plant WHERE code = '09XZ'), '09XZ gone');
SELECT set_config('app.user_id', '30000000-0000-0000-0000-000000000006', false);
SELECT pg_temp.expect_error('Segment used by profit centres cannot be requested for deletion',
  $q$SELECT erp.request_md_change('segment', 'P', 'delete', 'Test request')$q$, 'ERP-ORG-030');

SELECT pg_temp.check('Audit chain intact', verify_audit_chain(current_tenant()) IS NULL, (SELECT count(*) || ' events' FROM audit_event));
RESET ROLE;
\echo
SELECT n, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result, test, left(detail, 90) AS detail FROM results ORDER BY n;
SELECT count(*) FILTER (WHERE ok) || ' of ' || count(*) || ' checks pass' AS summary FROM results;
