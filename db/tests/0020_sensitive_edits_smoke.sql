-- Smoke test for 0020: sensitive fields need a second person; serial numbers are never reused (gaps explained).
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
\set ADM '''30000000-0000-0000-0000-000000000005'''

-- serials
SELECT pg_temp.check('Existing records got serial numbers per record type',
  (SELECT string_agg(serial || '=' || code, ' ' ORDER BY serial) FROM legal_entity) = '1=XYZL 2=UVWL', (SELECT string_agg(serial || '=' || code, ' ' ORDER BY serial) FROM legal_entity));
SELECT pg_temp.expect_error('A serial number cannot change', $$UPDATE erp.legal_entity SET serial = 9 WHERE code = 'XYZL'$$, 'ERP-MDM-030');

-- maker / checker for profit-centre edits and material blocks (set up directly here; in use it comes through the 0019 route)
RESET ROLE;
UPDATE md_action_policy SET authority = 'second_person', perm = 'master.request', approve_perm = 'master.approve'
 WHERE (record_type IN ('profit_centre', 'legal_entity') AND action = 'edit') OR (record_type = 'material' AND action = 'deactivate');
SET ROLE erp_app;

-- not sensitive: saved at once
UPDATE profit_centre SET name = 'Trading UV renamed' WHERE code = '01UVTA';
SELECT pg_temp.check('Non-sensitive fields are saved at once by one operator',
  (SELECT name FROM profit_centre WHERE code = '01UVTA') = 'Trading UV renamed' AND NOT EXISTS (SELECT 1 FROM md_change_request WHERE action = 'edit'), 'saved');

SELECT pg_temp.expect_error('A sensitive change needs a requester (the controller cannot raise it)',
  $$UPDATE erp.profit_centre SET valid_to = '2030-03-31' WHERE code = '01UVTA'$$, 'ERP-MDM-003');
SELECT set_config('app.user_id', :MDM, false);
SELECT pg_temp.expect_error('A sensitive change needs a reason',
  $$UPDATE erp.profit_centre SET valid_to = '2030-03-31' WHERE code = '01UVTA'$$, 'ERP-MDM-021');

SELECT set_config('erp.change_reason', 'Line to close at end of FY 2029-30', false);
UPDATE profit_centre SET valid_to = '2030-03-31', description = 'Trading line at UV, closing 2030' WHERE code = '01UVTA';
SELECT pg_temp.check('The sensitive part waits for approval; the current value stays live; the rest is saved',
  (SELECT valid_to FROM profit_centre WHERE code = '01UVTA') IS NULL
  AND (SELECT description FROM profit_centre WHERE code = '01UVTA') = 'Trading line at UV, closing 2030'
  AND (SELECT payload->'valid_to'->>'new' FROM md_change_request WHERE record_code = '01UVTA' AND status = 'pending') = '2030-03-31'
  AND (SELECT md_payload_labels(record_type, payload) FROM md_change_request WHERE record_code = '01UVTA' AND status = 'pending') = 'Valid to', 'pending');
UPDATE profit_centre SET valid_to = '2031-03-31' WHERE code = '01UVTA';
SELECT pg_temp.check('The maker amends their own pending request (resubmitted, original old value kept)',
  (SELECT count(*) FROM md_change_request WHERE action = 'edit') = 1
  AND (SELECT payload->'valid_to' FROM md_change_request WHERE record_code = '01UVTA' AND status = 'pending') = '{"old": null, "new": "2031-03-31"}'
  AND (SELECT resubmitted_at IS NOT NULL FROM md_change_request WHERE record_code = '01UVTA' AND status = 'pending'),
  (SELECT payload::text FROM md_change_request WHERE record_code = '01UVTA'));

-- another maker cannot change it meanwhile
RESET ROLE; INSERT INTO user_le_role VALUES ('a0000000-0000-0000-0000-000000000001', :ADM, 'b0000000-0000-0000-0000-000000000002', 'mdm_manager') ON CONFLICT DO NOTHING; SET ROLE erp_app;
SELECT set_config('app.user_id', :ADM, false);
SELECT pg_temp.expect_error('Nobody else changes those fields while a request waits',
  $$UPDATE erp.profit_centre SET valid_to = '2032-03-31' WHERE code = '01UVTA'$$, 'ERP-MDM-022');

SELECT set_config('app.user_id', :MDM, false);
SELECT pg_temp.expect_error('The maker cannot approve their own change',
  format('SELECT erp.decide_md_change(%L, true, null)', (SELECT request_id FROM md_change_request WHERE record_code = '01UVTA')), 'ERP-MDM-008');
SELECT set_config('app.user_id', :CTL, false);
SELECT decide_md_change((SELECT request_id FROM md_change_request WHERE record_code = '01UVTA'), true, null);
SELECT pg_temp.check('On approval the new value applies, with the request in the history',
  (SELECT valid_to FROM profit_centre WHERE code = '01UVTA') = '2031-03-31'
  AND (SELECT reason FROM md_history('profit_centre', '01UVTA') WHERE field = 'valid_to' LIMIT 1) LIKE 'Request 1:%',
  (SELECT status || coalesce(' ' || error, '') FROM md_change_request WHERE request_no = 1));

-- rejection leaves the record as it is
SELECT set_config('app.user_id', :MDM, false);
UPDATE profit_centre SET valid_to = '2029-03-31' WHERE code = '01UVTA';
SELECT set_config('app.user_id', :CTL, false);
SELECT pg_temp.expect_error('Rejecting needs a note',
  format('SELECT erp.decide_md_change(%L, false, null)', (SELECT request_id FROM md_change_request WHERE status = 'pending')), 'ERP-MDM-009');
SELECT decide_md_change((SELECT request_id FROM md_change_request WHERE status = 'pending'), false, 'Keep 2031 as agreed');
SELECT pg_temp.check('A rejected change leaves the approved value', (SELECT valid_to FROM profit_centre WHERE code = '01UVTA') = '2031-03-31', 'unchanged');

-- a value changed in the meantime: approval fails rather than overwrite it
SELECT set_config('app.user_id', :MDM, false);
UPDATE profit_centre SET valid_to = '2033-03-31' WHERE code = '01UVTA';
RESET ROLE; SET session_replication_role = replica; UPDATE profit_centre SET valid_to = '2034-03-31' WHERE code = '01UVTA'; SET session_replication_role = origin; SET ROLE erp_app;
SELECT set_config('app.user_id', :CTL, false);
SELECT decide_md_change((SELECT request_id FROM md_change_request WHERE status = 'pending'), true, null);
SELECT pg_temp.check('A stale request fails on approval instead of overwriting',
  (SELECT status = 'failed' AND error LIKE 'ERP-MDM-023%' FROM md_change_request WHERE request_no = (SELECT max(request_no) FROM md_change_request)),
  (SELECT status || ' ' || coalesce(error, '') FROM md_change_request WHERE request_no = (SELECT max(request_no) FROM md_change_request)));

-- legal name and registered address are sensitive
SELECT set_config('app.user_id', :MDM, false);
SELECT set_config('erp.change_reason', 'Registered office moved', false);
UPDATE address SET line1 = '7 New Registered Road' WHERE address_id = (SELECT reg_address_id FROM legal_entity WHERE code = 'XYZL');
UPDATE legal_entity SET name = 'XYZ Industries Private Limited' WHERE code = 'XYZL';
SELECT pg_temp.check('Legal name and registered address wait for approval, in one request',
  (SELECT line1 FROM address WHERE address_id = (SELECT reg_address_id FROM legal_entity WHERE code = 'XYZL')) = '12 Test Industrial Estate'
  AND (SELECT md_payload_labels(record_type, payload) FROM md_change_request WHERE record_code = 'XYZL' AND status = 'pending') = 'Legal name, Registered address',
  (SELECT md_payload_labels(record_type, payload) FROM md_change_request WHERE record_code = 'XYZL' AND status = 'pending'));
SELECT set_config('app.user_id', :CTL, false);
SELECT decide_md_change((SELECT request_id FROM md_change_request WHERE record_code = 'XYZL' AND status = 'pending'), true, null);
SELECT pg_temp.check('Approved: the new legal name and registered address apply',
  (SELECT line1 FROM address WHERE address_id = (SELECT reg_address_id FROM legal_entity WHERE code = 'XYZL')) = '7 New Registered Road'
  AND (SELECT name FROM legal_entity WHERE code = 'XYZL') = 'XYZ Industries Private Limited',
  (SELECT status || ' ' || coalesce(error, '') FROM md_change_request WHERE record_code = 'XYZL'));

-- blocking a material with a second person
SELECT set_config('app.user_id', :MDM, false);
SELECT set_config('erp.change_reason', 'Discontinued item', false);
UPDATE material SET blocked = true WHERE code = '1000000000';
SELECT pg_temp.check('Blocking waits for approval when deactivation needs a second person',
  NOT (SELECT blocked FROM material WHERE code = '1000000000')
  AND EXISTS (SELECT 1 FROM md_change_request WHERE record_code = '1000000000' AND action = 'deactivate' AND status = 'pending'), 'pending');
SELECT set_config('app.user_id', :CTL, false);
SELECT decide_md_change((SELECT request_id FROM md_change_request WHERE record_code = '1000000000' AND status = 'pending'), true, null);
SELECT pg_temp.check('Approved: the material is blocked', (SELECT blocked FROM material WHERE code = '1000000000'), 'blocked');

-- deletion leaves a gap; the code can be used again with a new serial
SELECT set_config('app.user_id', :MDM, false);
INSERT INTO segment (tenant_id, code, name, kind, description) VALUES (current_tenant(), 'Q', 'Quick test', 'unit', 'Test definition');
CREATE TEMP TABLE sq AS SELECT serial FROM segment WHERE kind = 'unit' AND code = 'Q';
SELECT request_md_change('segment', 'Q', 'delete', 'Set up by mistake');
SELECT set_config('app.user_id', :CTL, false);
SELECT decide_md_change((SELECT request_id FROM md_change_request WHERE record_code = 'Q' AND status = 'pending'), true, null);
SELECT pg_temp.check('The gap report shows the missing serial with its code and approved request',
  (SELECT code = 'Q' AND request_no IS NOT NULL FROM v_md_serial_gaps WHERE record_type = 'segment' AND serial = (SELECT serial FROM sq)),
  (SELECT string_agg(record_type || '#' || serial || ' ' || coalesce(code, '?') || ' req ' || coalesce(request_no::text, '?'), '; ') FROM v_md_serial_gaps));
SELECT set_config('app.user_id', :MDM, false);
INSERT INTO segment (tenant_id, code, name, kind, description) VALUES (current_tenant(), 'Q', 'Quick test again', 'unit', 'Test definition');
SELECT pg_temp.check('A deleted code can be created again later, with the next serial (the gap stays)',
  (SELECT serial FROM segment WHERE kind = 'unit' AND code = 'Q') = (SELECT serial FROM sq) + 1
  AND EXISTS (SELECT 1 FROM v_md_serial_gaps WHERE record_type = 'segment' AND serial = (SELECT serial FROM sq)), 'reused code, new serial');
SELECT pg_temp.check('Audit chain intact', verify_audit_chain(current_tenant()) IS NULL, (SELECT count(*) || ' events' FROM audit_event));
RESET ROLE;
\echo
SELECT n, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result, test, left(detail, 110) AS detail FROM results ORDER BY n;
SELECT count(*) FILTER (WHERE ok) || ' of ' || count(*) || ' checks pass' AS summary FROM results;
