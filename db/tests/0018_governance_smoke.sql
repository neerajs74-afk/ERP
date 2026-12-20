-- Smoke test for 0018: master-data governance (requests and approval, record types, validity, open items, definitions, retention, history).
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

\set MDM '''30000000-0000-0000-0000-000000000006'''
\set CTL '''30000000-0000-0000-0000-000000000007'''
\set FC  '''30000000-0000-0000-0000-000000000004'''

-- roles and the record-type register
SELECT pg_temp.check('ERP MDM Manager and ERP Controller roles exist',
  (SELECT string_agg(name, ', ' ORDER BY code) FROM role WHERE code IN ('mdm_manager', 'erp_controller')) = 'ERP Controller, ERP MDM Manager', 'roles');
SELECT pg_temp.check('Every record type has five actions; delete needs a second person',
  (SELECT count(*) FROM md_action_policy) = (SELECT count(*) * 5 FROM md_record_type)
  AND NOT EXISTS (SELECT 1 FROM md_action_policy WHERE action = 'delete' AND authority <> 'second_person')
  AND NOT EXISTS (SELECT 1 FROM md_action_policy WHERE action = 'create' AND authority <> 'single'), (SELECT count(*) || ' policies' FROM md_action_policy));
SELECT set_config('app.user_id', :FC, false);
SELECT pg_temp.expect_error('Authorities are not changed directly (only through a controlled change, 0019)',
  $$UPDATE erp.md_action_policy SET authority = 'second_person' WHERE record_type = 'plant' AND action = 'edit'$$, 'permission denied');
SELECT pg_temp.expect_error('One person cannot hold request and approve rights',
  $$INSERT INTO erp.user_le_role SELECT erp.current_tenant(), '30000000-0000-0000-0000-000000000006', le_id, 'erp_controller' FROM erp.legal_entity WHERE code = 'XYZL'$$, 'ERP-');

-- definitions required
SELECT pg_temp.expect_error('A segment needs a definition',
  $$INSERT INTO erp.segment (tenant_id, kind, code, name) VALUES (erp.current_tenant(), 'unit', 'Z', 'Spare')$$, 'segment_definition');
INSERT INTO segment (tenant_id, kind, code, name, description) VALUES (current_tenant(), 'unit', 'Z', 'Spare', 'Unused test segment');

-- delete by request and approval
SELECT pg_temp.expect_error('Deleting directly is not possible for the app login',
  $$DELETE FROM erp.segment WHERE kind = 'unit' AND code = 'Z'$$, 'permission denied');
SELECT pg_temp.expect_error('Only the ERP MDM Manager raises a deletion request',
  $$SELECT erp.request_md_change('segment', 'Z', 'delete', 'Not needed any more')$$, 'ERP-MDM-003');
SELECT set_config('app.user_id', :MDM, false);
SELECT pg_temp.expect_error('A reason is required', $$SELECT erp.request_md_change('segment', 'Z', 'delete', 'no')$$, 'check constraint');
CREATE TEMP TABLE rq AS SELECT (request_md_change('segment', 'Z', 'delete', 'Not needed any more')).request_id AS id;
SELECT pg_temp.expect_error('Only one pending request per record and action',
  $$SELECT erp.request_md_change('segment', 'Z', 'delete', 'Not needed any more')$$, 'duplicate key');
SELECT pg_temp.expect_error('The requester cannot approve',
  format('SELECT erp.decide_md_change(%L, true, NULL)', (SELECT id FROM rq)), 'ERP-MDM-007');
SELECT set_config('app.user_id', :CTL, false);
SELECT pg_temp.expect_error('Rejecting needs a reason', format('SELECT erp.decide_md_change(%L, false, NULL)', (SELECT id FROM rq)), 'ERP-MDM-009');
SELECT decide_md_change((SELECT id FROM rq), false, 'Keep it for the new business');
SELECT pg_temp.check('Rejected request leaves the record', (SELECT status FROM md_change_request WHERE request_id = (SELECT id FROM rq)) = 'rejected'
  AND EXISTS (SELECT 1 FROM segment WHERE code = 'Z'), 'rejected, Z kept');
SELECT set_config('app.user_id', :MDM, false);
TRUNCATE rq; INSERT INTO rq SELECT (request_md_change('segment', 'Z', 'delete', 'Not needed any more')).request_id;
SELECT set_config('app.user_id', :CTL, false);
SELECT decide_md_change((SELECT id FROM rq), true, 'Agreed');
SELECT pg_temp.check('Approved request deletes the record', NOT EXISTS (SELECT 1 FROM segment WHERE code = 'Z')
  AND (SELECT status FROM md_change_request WHERE request_id = (SELECT id FROM rq)) = 'approved', 'Z deleted');
SELECT pg_temp.check('The deletion carries the request in the audit trail and history',
  EXISTS (SELECT 1 FROM md_history('segment', 'Z') WHERE lower(action) = 'delete' AND request_no IS NOT NULL AND reason LIKE 'Request %: Not needed any more'),
  coalesce((SELECT string_agg(action || ' ' || coalesce(reason, '-'), '; ') FROM md_history('segment', 'Z')), 'none'));
-- a child appears between request and approval: the approval fails safely
SELECT set_config('app.user_id', :MDM, false);
TRUNCATE rq; INSERT INTO rq SELECT (request_md_change('catalogue_entry', 'B04', 'delete', 'Duplicate entry')).request_id;
SELECT set_config('app.user_id', :FC, false);
SELECT allocate_cost_centres((SELECT pc_id FROM profit_centre WHERE code = '02XZKE'), '{B04}');
SELECT set_config('app.user_id', :CTL, false);
SELECT decide_md_change((SELECT id FROM rq), true, NULL);
SELECT pg_temp.check('Approval of a request whose record gained children fails and keeps it',
  (SELECT status = 'failed' AND error LIKE 'ERP-ORG-030%' FROM md_change_request WHERE request_id = (SELECT id FROM rq))
  AND EXISTS (SELECT 1 FROM cc_template WHERE letter = 'B' AND num = '04'), (SELECT status || ': ' || coalesce(error, '') FROM md_change_request WHERE request_id = (SELECT id FROM rq)));

-- validity dates and roll-over
SELECT set_config('app.user_id', :FC, false);
UPDATE profit_centre SET valid_to = '2026-03-31', renew = 'yearly' WHERE code = '02XZKE';
SELECT set_config('app.user_id', '30000000-0000-0000-0000-000000000001', false);
CREATE TEMP TABLE jh AS SELECT gen_random_uuid() AS id;
INSERT INTO journal_header (doc_id, tenant_id, le_id, doc_type, doc_date, posting_date, doc_currency, created_by)
  SELECT id, current_tenant(), 'b0000000-0000-0000-0000-000000000001', 'JV', '2026-12-15', '2026-12-15', 'INR', current_app_user() FROM jh;
SELECT pg_temp.expect_error('A posting date outside the profit centre validity is refused',
  $$INSERT INTO erp.journal_line (tenant_id, doc_id, line_no, le_id, account_id, dc, amount_doc, bplace_id, pc_id, cc_id)
    SELECT erp.current_tenant(), (SELECT id FROM jh), 1, 'b0000000-0000-0000-0000-000000000001', account_id, 'D', 100,
           (SELECT bplace_id FROM erp.business_place WHERE code = 'XYZ-KA'), (SELECT pc_id FROM erp.profit_centre WHERE code = '02XZKE'),
           (SELECT cc_id FROM erp.cost_centre WHERE code = '02XZKEA01') FROM erp.gl_account WHERE code = '500300'$$, 'ERP-FI-027');
SELECT set_config('app.user_id', :FC, false);
SELECT pg_temp.check('Roll-over extends a yearly validity until it covers the date',
  (SELECT valid_to FROM rollover_validity('2026-12-20') WHERE code = '02XZKE') = '2027-03-31', (SELECT valid_to::text FROM profit_centre WHERE code = '02XZKE'));
SELECT set_config('app.user_id', '30000000-0000-0000-0000-000000000001', false);
INSERT INTO journal_line (tenant_id, doc_id, line_no, le_id, account_id, dc, amount_doc, bplace_id, pc_id, cc_id)
  SELECT current_tenant(), (SELECT id FROM jh), 1, 'b0000000-0000-0000-0000-000000000001', account_id, 'D', 100,
         (SELECT bplace_id FROM business_place WHERE code = 'XYZ-KA'), (SELECT pc_id FROM profit_centre WHERE code = '02XZKE'),
         (SELECT cc_id FROM cost_centre WHERE code = '02XZKEA01') FROM gl_account WHERE code = '500300';
SELECT pg_temp.check('After roll-over the line is accepted', EXISTS (SELECT 1 FROM journal_line WHERE doc_id = (SELECT id FROM jh)), 'line in');

-- open items before deactivation
SELECT set_config('app.user_id', :FC, false);
SELECT pg_temp.expect_error('A cost centre on an unposted document cannot be deactivated',
  $$UPDATE erp.cost_centre SET blocked = true WHERE code = '02XZKEA01'$$, 'ERP-ORG-053');
RESET ROLE; SET session_replication_role = replica;      -- a posted balance this year on 02XZKEH02 (set up directly)
INSERT INTO journal_header (doc_id, tenant_id, le_id, doc_type, doc_date, posting_date, doc_currency, created_by, status, doc_number, fiscal_year)
  VALUES ('99999999-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000001', 'b0000000-0000-0000-0000-000000000001', 'JV',
          current_date, current_date, 'INR', '30000000-0000-0000-0000-000000000001', 'posted', 'T/1', 2026);
INSERT INTO journal_line (tenant_id, doc_id, line_no, le_id, account_id, dc, amount_doc, amount_local, bplace_id, pc_id, cc_id)
  SELECT 'a0000000-0000-0000-0000-000000000001', '99999999-0000-0000-0000-000000000001', 1, 'b0000000-0000-0000-0000-000000000001', account_id, 'D', 2500, 2500,
         (SELECT bplace_id FROM erp.business_place WHERE code = 'XYZ-KA'), (SELECT pc_id FROM erp.profit_centre WHERE code = '02XZKE'),
         (SELECT cc_id FROM erp.cost_centre WHERE code = '02XZKEH02') FROM erp.gl_account WHERE code = '500300';
SET session_replication_role = origin; SET ROLE erp_app;
SELECT pg_temp.expect_error('A cost centre with a balance this year cannot be deactivated',
  $$UPDATE erp.cost_centre SET blocked = true WHERE code = '02XZKEH02'$$, 'a balance of 2,500.00');

-- retention and history
SELECT pg_temp.check('Retention follows the longest statute: 8 years (Companies Act)',
  (SELECT years_after_year_end = 8 AND governed_by LIKE 'Companies Act%' FROM v_retention), (SELECT years_after_year_end || ' ' || governed_by FROM v_retention));
UPDATE legal_entity SET contact_name = 'Changed Contact' WHERE code = 'XYZL';
SELECT pg_temp.check('History shows who changed which field from what to what',
  EXISTS (SELECT 1 FROM md_history('legal_entity', 'XYZL') WHERE field = 'contact_name' AND new_value = 'Changed Contact' AND by_user = 'Farhan Controller'),
  (SELECT string_agg(field || ': ' || coalesce(old_value, '-') || ' -> ' || coalesce(new_value, '-') || ' by ' || by_user, '; ') FROM md_history('legal_entity', 'XYZL') LIMIT 3));
SELECT pg_temp.check('Audit chain intact', verify_audit_chain(current_tenant()) IS NULL, (SELECT count(*) || ' events' FROM audit_event));
RESET ROLE;
\echo
SELECT n, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result, test, left(detail, 90) AS detail FROM results ORDER BY n;
SELECT count(*) FILTER (WHERE ok) || ' of ' || count(*) || ' checks pass' AS summary FROM results;
