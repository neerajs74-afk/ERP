-- Smoke test for 0015: cost centres are allocations of catalogue entries (dxx); names come from the catalogue.
-- Run after all migrations and seed/0001_synthetic_abg.sql. Runs as erp_app (RLS active).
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

SET ROLE erp_app;
SELECT set_config('app.tenant_id', 'a0000000-0000-0000-0000-000000000001', false);
SELECT set_config('app.user_id', '30000000-0000-0000-0000-000000000004', false);

SELECT set_config('app.user_id', '30000000-0000-0000-0000-000000000005', false);   -- super admin (master.manage)

SELECT pg_temp.check('Seed names come from the catalogue', (SELECT name FROM cost_centre WHERE code = '01XZPEB01') = 'Production lines',
  (SELECT name FROM cost_centre WHERE code = '01XZPEB01'));
-- any catalogue entry can go to any profit centre: D02 (Taxation, suited to HOF/ISD) to the crushing plant 01XZPE
SELECT pg_temp.check('Allocate two entries to a profit centre',
  allocate_cost_centres((SELECT pc_id FROM profit_centre WHERE code = '01XZPE'), '{D01,D02}') = 2, '2 allocated');
SELECT pg_temp.check('Allocated cost centres carry the catalogue name and definition',
  (SELECT name = 'Taxation and compliance' AND description LIKE 'GST, TDS%' FROM cost_centre WHERE code = '01XZPED02'), 'D02');
SELECT pg_temp.check('The department is ticked on the plant', EXISTS
  (SELECT 1 FROM plant_department pd JOIN plant p USING (plant_id) WHERE p.code = '01XZ' AND pd.letter = 'D'), 'D ticked at 01XZ');
SELECT pg_temp.expect_error('An entry not in the catalogue cannot be allocated',
  $$SELECT erp.allocate_cost_centres((SELECT pc_id FROM erp.profit_centre WHERE code = '01XZPE'), '{D09}')$$, 'ERP-ORG-039');
SELECT pg_temp.expect_error('An entry cannot be allocated twice to one profit centre',
  $$SELECT erp.allocate_cost_centres((SELECT pc_id FROM erp.profit_centre WHERE code = '01XZPE'), '{D01}')$$, 'ERP-ORG-040');
SELECT pg_temp.expect_error('A department not given to the entity cannot be allocated',
  $$SELECT erp.allocate_cost_centres((SELECT pc_id FROM erp.profit_centre WHERE code = '01UVTA'), '{K01}')$$, 'ERP-ORG-034');
SELECT pg_temp.expect_error('Nothing chosen', $$SELECT erp.allocate_cost_centres((SELECT pc_id FROM erp.profit_centre WHERE code = '01UVTA'), '{}')$$, 'ERP-ORG-042');
UPDATE cc_template SET active = false WHERE letter = 'D' AND num = '03';
SELECT pg_temp.expect_error('An inactive entry cannot be allocated',
  $$SELECT erp.allocate_cost_centres((SELECT pc_id FROM erp.profit_centre WHERE code = '03XZAC'), '{D03}')$$, 'ERP-ORG-041');
UPDATE cost_centre SET name = 'Typed name' WHERE code = '01XZPED02';
SELECT pg_temp.check('A typed name is replaced by the catalogue name', (SELECT name FROM cost_centre WHERE code = '01XZPED02') = 'Taxation and compliance', 'kept');
UPDATE cc_template SET name = 'Taxation', description = 'GST, TDS and income tax.' WHERE letter = 'D' AND num = '02';
SELECT pg_temp.check('Renaming the catalogue entry renames its allocations',
  (SELECT name = 'Taxation' AND description = 'GST, TDS and income tax.' FROM cost_centre WHERE code = '01XZPED02'), 'renamed');
SELECT pg_temp.check('An allocated catalogue entry cannot be deleted: it is blocked by its allocation',
  (SELECT codes FROM org_impact('catalogue_entry', 'D02', 'delete') WHERE effect = 'blocks') = '01XZPED02', '01XZPED02');
SELECT pg_temp.expect_error('...and the app login cannot delete catalogue entries directly (0018)',
  $$DELETE FROM erp.cc_template WHERE letter = 'D' AND num = '02'$$, 'permission denied');
SELECT pg_temp.check('Audit chain intact', verify_audit_chain(current_tenant()) IS NULL, (SELECT count(*) || ' events' FROM audit_event));
RESET ROLE;
\echo
SELECT n, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result, test, left(detail, 90) AS detail FROM results ORDER BY n;
SELECT count(*) FILTER (WHERE ok) || ' of ' || count(*) || ' checks pass' AS summary FROM results;
