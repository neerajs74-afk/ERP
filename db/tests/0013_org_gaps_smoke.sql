-- Smoke test for 0013: every active profit centre keeps an active cost centre; coverage and gaps views.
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

SELECT pg_temp.check('Seed: every active profit centre has an active cost centre',
  NOT EXISTS (SELECT 1 FROM v_pc_coverage WHERE active AND status <> 'ok'), (SELECT string_agg(profit_centre || ' ' || cc_active, ', ') FROM v_pc_coverage));
SELECT pg_temp.check('Seed: no gap errors', NOT EXISTS (SELECT 1 FROM v_org_gaps WHERE severity = 'error'),
  coalesce((SELECT string_agg(code || ': ' || issue, '; ') FROM v_org_gaps WHERE severity = 'error'), 'none'));
SELECT pg_temp.check('Coverage lists the departments covered',
  (SELECT departments_covered = '{A,B,H,K}' AND departments_open = '{}' FROM v_pc_coverage WHERE profit_centre = '02XZKE'),
  (SELECT departments_covered::text || ' / ' || departments_open::text FROM v_pc_coverage WHERE profit_centre = '02XZKE'));

-- leave 02UVAC with one active cost centre (A01)
UPDATE cost_centre SET blocked = true WHERE code IN ('02UVACD01', '02UVACE01', '02UVACO01');
SELECT pg_temp.expect_error('The last active cost centre cannot be deactivated',
  $$UPDATE erp.cost_centre SET blocked = true WHERE code = '02UVACA01'$$, 'ERP-ORG-038');
RESET ROLE; SET ROLE erp_system;      -- deletes run as erp_system, inside an approved request (0018)
SELECT pg_temp.expect_error('The last active cost centre cannot be deleted',
  $$DELETE FROM erp.cost_centre WHERE code = '02UVACA01'$$, 'ERP-ORG-038');
RESET ROLE; SET ROLE erp_app;
UPDATE cost_centre SET blocked = true WHERE code = '02XZKEH02';
SELECT pg_temp.check('Another cost centre of a covered profit centre can be deactivated',
  (SELECT blocked FROM cost_centre WHERE code = '02XZKEH02'), 'deactivated');

-- profit centre deactivated first, then its last cost centre: allowed; reactivating the profit centre shows the gap
UPDATE profit_centre SET blocked = true WHERE code = '02UVAC';
UPDATE cost_centre SET blocked = true WHERE code = '02UVACA01';
SELECT pg_temp.check('With the profit centre inactive its cost centre can be deactivated',
  (SELECT blocked FROM cost_centre WHERE code = '02UVACA01'), 'deactivated');
SELECT pg_temp.check('Inactive profit centre is not a gap', (SELECT status FROM v_pc_coverage WHERE profit_centre = '02UVAC') = 'inactive', 'inactive');
UPDATE profit_centre SET blocked = false WHERE code = '02UVAC';
SELECT pg_temp.check('Reactivated profit centre with only inactive cost centres is a gap',
  (SELECT status FROM v_pc_coverage WHERE profit_centre = '02UVAC') = 'only_inactive'
  AND EXISTS (SELECT 1 FROM v_org_gaps WHERE severity = 'error' AND code = '02UVAC'), 'only_inactive');
UPDATE cost_centre SET blocked = false WHERE code = '02UVACA01';
SELECT pg_temp.check('Reactivating the cost centre closes the gap', (SELECT status FROM v_pc_coverage WHERE profit_centre = '02UVAC') = 'ok', 'ok');
SELECT pg_temp.check('Audit chain intact', verify_audit_chain(current_tenant()) IS NULL, (SELECT count(*) || ' events' FROM audit_event));
RESET ROLE;
\echo
SELECT n, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result, test, left(detail, 90) AS detail FROM results ORDER BY n;
SELECT count(*) FILTER (WHERE ok) || ' of ' || count(*) || ' checks pass' AS summary FROM results;
