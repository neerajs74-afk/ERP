-- Smoke test for 0016: several profit centres per plant, plant-specific catalogue entries, top-down structure check.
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

-- several profit centres per plant
SELECT pg_temp.check('Seed: plant 01XZ has two profit centres, 01XZPE primary',
  (SELECT string_agg(pc.code || CASE WHEN is_primary THEN '*' ELSE '' END, ' ' ORDER BY pc.code) FROM profit_centre pc JOIN plant p USING (plant_id) WHERE p.code = '01XZ') = '01XZPE* 01XZTA',
  (SELECT string_agg(pc.code || CASE WHEN is_primary THEN '*' ELSE '' END, ' ' ORDER BY pc.code) FROM profit_centre pc JOIN plant p USING (plant_id) WHERE p.code = '01XZ'));
SELECT set_primary_profit_centre((SELECT pc_id FROM profit_centre WHERE code = '01XZTA'));
SELECT pg_temp.check('The primary profit centre can be changed',
  (SELECT is_primary FROM profit_centre WHERE code = '01XZTA') AND NOT (SELECT is_primary FROM profit_centre WHERE code = '01XZPE'), '01XZTA primary');
SELECT set_primary_profit_centre((SELECT pc_id FROM profit_centre WHERE code = '01XZPE'));
SELECT pg_temp.check('Department coverage is per plant: B at 01XZ is covered by either profit centre',
  (SELECT cc_active FROM v_plant_department WHERE plant = '01XZ' AND letter = 'B') = 3, '01XZPEB01, 01XZPEB05, 01XZTAB03');

-- plant-specific catalogue entries
SELECT pg_temp.expect_error('A plant-specific entry cannot be allocated at another plant',
  $$SELECT erp.allocate_cost_centres((SELECT pc_id FROM erp.profit_centre WHERE code = '02XZKE'), '{B05}')$$, 'ERP-ORG-044');
SELECT pg_temp.check('...but can at its own plant, on another profit centre there',
  allocate_cost_centres((SELECT pc_id FROM profit_centre WHERE code = '01XZTA'), '{B05}') = 1, '01XZTAB05');
SELECT pg_temp.check('Suggestions leave out entries restricted to other plants',
  NOT EXISTS (SELECT 1 FROM cc_suggestions((SELECT pc_id FROM profit_centre WHERE code = '02XZKE')) WHERE letter = 'B' AND num = '05'), 'no B05 at 02XZ');
SELECT pg_temp.expect_error('Narrowing an entry to plants that strand its allocations is refused (at commit)',
  'DO $b$ BEGIN
      DELETE FROM erp.cc_template_plant WHERE letter = ''B'' AND num = ''05'';
      INSERT INTO erp.cc_template_plant SELECT tenant_id, ''B'', ''05'', plant_id FROM erp.plant WHERE code = ''02XZ'';
      SET CONSTRAINTS ALL IMMEDIATE;
    END $b$', 'ERP-ORG-045');

-- top-down structure check
SELECT pg_temp.check('Seed: no errors or warnings', NOT EXISTS (SELECT 1 FROM v_org_gaps WHERE severity IN ('error', 'warning')),
  coalesce((SELECT string_agg(object || ' ' || code || ': ' || issue, '; ') FROM v_org_gaps WHERE severity <> 'info'), 'none'));
UPDATE legal_entity SET tan = NULL WHERE code = 'UVWL';
SELECT pg_temp.check('Legal entity without TAN is a warning at level 2',
  EXISTS (SELECT 1 FROM v_org_gaps WHERE severity = 'warning' AND object = 'legal_entity' AND code = 'UVWL' AND level = 2 AND issue LIKE 'TAN missing%'), 'TAN');
UPDATE business_place SET address_id = NULL WHERE code = 'UVW-GJ';
SELECT pg_temp.check('GSTIN without address is a warning at level 3',
  EXISTS (SELECT 1 FROM v_org_gaps WHERE object = 'business_place' AND code = 'UVW-GJ' AND level = 3), 'address');
UPDATE profit_centre SET blocked = true WHERE code IN ('02UVAC');
SELECT pg_temp.check('Plant whose only profit centre is inactive is an error at level 4',
  EXISTS (SELECT 1 FROM v_org_gaps WHERE severity = 'error' AND object = 'plant' AND code = '02UV' AND level = 4 AND issue LIKE 'No profit centre%'), '02UV');
SELECT pg_temp.check('Checks come top down: entity, GSTIN, then plant',
  (SELECT array_agg(level ORDER BY sort) = array_agg(level ORDER BY level, sort) AND array_agg(DISTINCT level) = '{2,3,4}' FROM v_org_gaps WHERE severity <> 'info'),
  (SELECT array_agg(level ORDER BY sort)::text FROM v_org_gaps WHERE severity <> 'info'));
SELECT pg_temp.expect_error('A plant must have a function',
  $$UPDATE erp.plant SET function = NULL WHERE code = '01XZ'$$, 'not-null');
SELECT pg_temp.check('Audit chain intact', verify_audit_chain(current_tenant()) IS NULL, (SELECT count(*) || ' events' FROM audit_event));
RESET ROLE;
\echo
SELECT n, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result, test, left(detail, 90) AS detail FROM results ORDER BY n;
SELECT count(*) FILTER (WHERE ok) || ' of ' || count(*) || ' checks pass' AS summary FROM results;
