-- Smoke test for 0014: department coverage by severity (active department -> error, inactive -> info), usage.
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


SELECT pg_temp.check('Seed: no errors or warnings', NOT EXISTS (SELECT 1 FROM v_org_gaps WHERE severity IN ('error', 'warning')),
  coalesce((SELECT string_agg(code || ': ' || issue, '; ') FROM v_org_gaps WHERE severity <> 'info'), 'none'));
SELECT pg_temp.check('Seed: departments given to XYZL but used at no plant are information',
  (SELECT string_agg(code, '' ORDER BY code) FROM v_org_gaps WHERE severity = 'info' AND object = 'department' AND issue LIKE 'Given to XYZL%') = 'CO',
  (SELECT string_agg(code || ' ' || issue, '; ') FROM v_org_gaps WHERE severity = 'info'));

-- an active department ticked on the plant loses its only cost centre -> red gap
UPDATE cost_centre SET blocked = true WHERE code = '02XZKEB02';
SELECT pg_temp.check('Active department without a cost centre is an error',
  EXISTS (SELECT 1 FROM v_org_gaps WHERE severity = 'error' AND object = 'plant' AND code = '02XZ' AND issue LIKE 'Department B (%) is ticked but none of the plant''s profit centres has an active cost centre for it'),
  coalesce((SELECT string_agg(issue, '; ') FROM v_org_gaps WHERE code = '02XZ'), 'none'));
SELECT pg_temp.check('Coverage marks it as a gap', (SELECT departments_gap = '{B}' AND departments_open = '{B}' FROM v_pc_coverage WHERE profit_centre = '02XZKE'), 'B');
SELECT pg_temp.check('Matrix row: ticked, active, no active cost centre, one inactive',
  (SELECT ticked AND department_active AND cc_active = 0 AND cc_inactive = 1 FROM v_pc_department WHERE profit_centre = '02XZKE' AND letter = 'B'), 'B at 02XZKE');

-- the same with the department inactive -> information only
UPDATE cost_centre SET blocked = true WHERE code = '02XZKEK01';
UPDATE cc_department SET active = false WHERE letter = 'K';
SELECT pg_temp.check('Inactive department without a cost centre is information',
  EXISTS (SELECT 1 FROM v_org_gaps WHERE severity = 'info' AND code = '02XZ' AND issue LIKE 'Department K (%) is inactive%')
  AND NOT EXISTS (SELECT 1 FROM v_org_gaps WHERE severity = 'error' AND issue LIKE 'Department K %'),
  coalesce((SELECT string_agg(severity || ' ' || issue, '; ') FROM v_org_gaps WHERE code = '02XZ'), 'none'));
SELECT pg_temp.check('Coverage keeps it apart from gaps', (SELECT departments_info = '{K}' AND departments_gap = '{B}' FROM v_pc_coverage WHERE profit_centre = '02XZKE'), 'K info, B gap');
UPDATE cc_department SET active = true WHERE letter = 'K';
UPDATE cost_centre SET blocked = false WHERE code IN ('02XZKEB02', '02XZKEK01');
SELECT pg_temp.check('Both closed again', NOT EXISTS (SELECT 1 FROM v_org_gaps WHERE code IN ('02XZ', '02XZKE')), 'clean');

SELECT pg_temp.check('Department usage counts plants and cost centres',
  (SELECT plants = 5 AND cost_centres = 5 AND legal_entities = '{UVWL,XYZL}' FROM v_department_usage WHERE letter = 'A'),
  (SELECT plants || ' plants, ' || cost_centres || ' cost centres, ' || legal_entities::text FROM v_department_usage WHERE letter = 'A'));
SELECT pg_temp.check('Audit chain intact', verify_audit_chain(current_tenant()) IS NULL, (SELECT count(*) || ' events' FROM audit_event));
RESET ROLE;
\echo
SELECT n, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result, test, left(detail, 90) AS detail FROM results ORDER BY n;
SELECT count(*) FILTER (WHERE ok) || ' of ' || count(*) || ' checks pass' AS summary FROM results;
