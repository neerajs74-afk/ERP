-- Smoke test for 0012: only the system's own audited functions can write audit events.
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
-- a look-alike of an allowed caller, as a temporary function
CREATE FUNCTION pg_temp.trg_audit() RETURNS void LANGUAGE plpgsql AS $$
BEGIN PERFORM erp.write_audit(erp.current_tenant(), 'x', 'k', 'forged', NULL, NULL); END $$;
GRANT EXECUTE ON FUNCTION pg_temp.trg_audit() TO erp_app;

SET ROLE erp_app;
SELECT set_config('app.tenant_id', 'a0000000-0000-0000-0000-000000000001', false);
SELECT set_config('app.user_id', '30000000-0000-0000-0000-000000000001', false);
CREATE TEMP TABLE n0 AS SELECT count(*) AS c FROM audit_event;

SELECT pg_temp.expect_error('Direct call from the app login is refused',
  $$SELECT erp.write_audit(erp.current_tenant(), 'journal_header', 'x', 'posted', NULL, NULL)$$, 'permission denied');
SELECT pg_temp.expect_error('Call from an anonymous block is refused',
  'DO $b$ BEGIN PERFORM erp.write_audit(erp.current_tenant(), ''x'', ''k'', ''forged'', NULL, NULL); END $b$', 'permission denied');
SELECT pg_temp.expect_error('Call from a temporary look-alike function is refused',
  $$SELECT pg_temp.trg_audit()$$, 'permission denied');
SELECT pg_temp.expect_error('App login cannot create functions in the erp schema',
  $$CREATE FUNCTION erp.trg_audit2() RETURNS int LANGUAGE sql AS 'SELECT 1'$$, 'permission denied');
SELECT pg_temp.expect_error('App login cannot create functions in public',
  $$CREATE FUNCTION public.accept_migration(int) RETURNS int LANGUAGE sql AS 'SELECT 1'$$, 'permission denied');
SELECT pg_temp.check('No forged event reached the chain',
  (SELECT count(*) FROM audit_event WHERE action = 'forged') = 0 AND (SELECT count(*) FROM audit_event) = (SELECT c FROM n0), 'count unchanged');

-- the audit trigger still records ordinary changes
UPDATE segment SET description = 'Audit lock-down test' WHERE code = (SELECT min(code) FROM segment);
SELECT pg_temp.check('Trigger-written events still record', EXISTS
  (SELECT 1 FROM audit_event WHERE table_name = 'segment' AND after_val->>'description' = 'Audit lock-down test'), 'segment update audited');
SELECT record_setup_link_emailed('30000000-0000-0000-0000-000000000002', 'log', 'invite');
SELECT pg_temp.check('The narrow setup-link recorder writes its one event', EXISTS
  (SELECT 1 FROM audit_event WHERE action = 'setup_link_emailed' AND record_key = '30000000-0000-0000-0000-000000000002'), 'recorded');
SELECT pg_temp.expect_error('The setup-link recorder refuses other purposes',
  $$SELECT erp.record_setup_link_emailed('30000000-0000-0000-0000-000000000002', 'log', 'posted')$$, 'ERP-AUD-002');
SELECT pg_temp.expect_error('The setup-link recorder refuses users of another tenant',
  $$SELECT erp.record_setup_link_emailed('99999999-0000-0000-0000-000000000002', 'log', 'invite')$$, 'ERP-AUD-002');
SELECT pg_temp.check('Audit chain intact', verify_audit_chain(current_tenant()) IS NULL, (SELECT count(*) || ' events' FROM audit_event));
RESET ROLE;
\echo
SELECT n, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result, test, left(detail, 90) AS detail FROM results ORDER BY n;
SELECT count(*) FILTER (WHERE ok) || ' of ' || count(*) || ' checks pass' AS summary FROM results;
