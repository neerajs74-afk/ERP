-- Smoke test for 0019: changes to a record type's authority are provisional until their follow-up actions are cleared.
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

SELECT set_config('app.user_id', :FC, false);
SELECT pg_temp.expect_error('Only the ERP Controller proposes a change',
  $$SELECT erp.propose_policy_change('plant', 'delete', true, 'single', 'Simplify for a small group')$$, 'ERP-MDM-010');

-- single operator -> second person for profit-centre edits: the authority must be split first
SELECT set_config('app.user_id', :CTL, false);
CREATE TEMP TABLE ch AS SELECT (propose_policy_change('profit_centre', 'edit', true, 'second_person', 'Profit centre changes need a checker')).change_id AS id;
SELECT pg_temp.check('The change is provisional and the old setting stays in force',
  (SELECT status FROM md_policy_change WHERE change_id = (SELECT id FROM ch)) = 'provisional'
  AND (SELECT authority FROM md_action_policy WHERE record_type = 'profit_centre' AND action = 'edit') = 'single', 'provisional, still single');
SELECT pg_temp.check('Impacted users are listed: everyone who edits profit centres alone today',
  (SELECT string_agg(u.display_name, ', ' ORDER BY u.display_name) FROM md_followup f JOIN app_user u USING (user_id)
    WHERE f.change_id = (SELECT id FROM ch) AND f.kind = 'user_review') = 'Arjun Admin, Farhan Controller, Meera MDM Manager',
  (SELECT string_agg(u.display_name, ', ' ORDER BY u.display_name) FROM md_followup f JOIN app_user u USING (user_id) WHERE f.change_id = (SELECT id FROM ch) AND f.kind = 'user_review'));
SELECT pg_temp.check('Requester, approver per entity and the edit workflow are in place (cleared automatically); reviews remain',
  (SELECT bool_and(cleared) FROM md_followup WHERE change_id = (SELECT id FROM ch) AND kind IN ('requester', 'approver', 'workflow'))
  AND NOT (SELECT bool_or(cleared) FROM md_followup WHERE change_id = (SELECT id FROM ch) AND kind = 'user_review'),
  (SELECT string_agg(kind || '=' || cleared, ', ' ORDER BY seq) FROM md_followup WHERE change_id = (SELECT id FROM ch)));
SELECT pg_temp.expect_error('No second change on the same setting while follow-ups remain',
  $$SELECT erp.propose_policy_change('profit_centre', 'edit', false, 'single', 'Stop edits altogether')$$, 'ERP-MDM-012');
SELECT pg_temp.expect_error('An automatic follow-up cannot be ticked off by hand',
  format('SELECT erp.clear_followup(%L, %L)', (SELECT followup_id FROM md_followup WHERE change_id = (SELECT id FROM ch) AND kind = 'requester' LIMIT 1), 'done'), 'ERP-MDM-015');
SELECT pg_temp.expect_error('Clearing a review needs a note',
  format('SELECT erp.clear_followup(%L, %L)', (SELECT followup_id FROM md_followup WHERE change_id = (SELECT id FROM ch) AND kind = 'user_review' LIMIT 1), ''), 'ERP-MDM-016');

-- a second, independent change: delete of segments back to one operator; it clears and applies on its own
CREATE TEMP TABLE ch2 AS SELECT (propose_policy_change('segment', 'delete', true, 'single', 'Segments are rarely deleted; keep it simple')).change_id AS id;
SELECT pg_temp.check('Back to one operator: pending requests and an operator per entity are checked, requesters and approvers reviewed',
  (SELECT string_agg(DISTINCT kind, ',' ORDER BY kind) FROM md_followup WHERE change_id = (SELECT id FROM ch2)) = 'operator,pending_requests,user_review', 'kinds');
SELECT clear_followup(followup_id, 'Roles confirmed with the person') FROM md_followup WHERE change_id = (SELECT id FROM ch2) AND kind = 'user_review' ORDER BY seq;
SELECT pg_temp.check('Once its follow-ups are cleared the second change is effective, while the first stays provisional',
  (SELECT status FROM md_policy_change WHERE change_id = (SELECT id FROM ch2)) = 'effective'
  AND (SELECT authority FROM md_action_policy WHERE record_type = 'segment' AND action = 'delete') = 'single'
  AND (SELECT status FROM md_policy_change WHERE change_id = (SELECT id FROM ch)) = 'provisional', 'incremental');

-- the first change: once the reviews are cleared it is effective (the edit workflow exists since 0020)
SELECT clear_followup(followup_id, 'Discussed; roles split') FROM md_followup WHERE change_id = (SELECT id FROM ch) AND kind = 'user_review' ORDER BY seq;
SELECT pg_temp.check('A change stays provisional until every follow-up is cleared, then takes effect',
  (SELECT status FROM md_policy_change WHERE change_id = (SELECT id FROM ch)) = 'effective'
  AND (SELECT authority FROM md_action_policy WHERE record_type = 'profit_centre' AND action = 'edit') = 'second_person', 'effective');
CREATE TEMP TABLE chw AS SELECT (propose_policy_change('plant', 'edit', false, 'single', 'Freeze plant changes for audit')).change_id AS id;
SELECT withdraw_policy_change((SELECT id FROM chw), 'Not needed after all');
SELECT pg_temp.check('A withdrawn change leaves the setting as it was',
  (SELECT allowed FROM md_action_policy WHERE record_type = 'plant' AND action = 'edit')
  AND (SELECT status FROM md_policy_change WHERE change_id = (SELECT id FROM chw)) = 'withdrawn', 'withdrawn');

-- requester missing in an entity: the change waits until the role is given
SELECT set_config('app.user_id', '30000000-0000-0000-0000-000000000005', false);    -- super admin manages users
RESET ROLE; DELETE FROM user_le_role WHERE user_id = :MDM AND le_id = 'b0000000-0000-0000-0000-000000000002'; SET ROLE erp_app;
SELECT set_config('app.user_id', :CTL, false);
CREATE TEMP TABLE ch3 AS SELECT (propose_policy_change('segment', 'delete', true, 'second_person', 'Back to maker and checker')).change_id AS id;
SELECT pg_temp.check('An entity without a requester keeps the change provisional',
  (SELECT cleared FROM md_followup WHERE change_id = (SELECT id FROM ch3) AND kind = 'requester' AND le_id = 'b0000000-0000-0000-0000-000000000002') = false, 'UVWL has no requester');
SELECT clear_followup(followup_id, 'Agreed with the person') FROM md_followup WHERE change_id = (SELECT id FROM ch3) AND kind = 'user_review' ORDER BY seq;
RESET ROLE; INSERT INTO user_le_role VALUES ('a0000000-0000-0000-0000-000000000001', :MDM, 'b0000000-0000-0000-0000-000000000002', 'mdm_manager'); SET ROLE erp_app;
SELECT refresh_policy_changes();
SELECT pg_temp.check('Giving the role and re-checking makes the change effective',
  (SELECT status FROM md_policy_change WHERE change_id = (SELECT id FROM ch3)) = 'effective'
  AND (SELECT authority FROM md_action_policy WHERE record_type = 'segment' AND action = 'delete') = 'second_person', 'effective');
SELECT pg_temp.check('Audit chain intact', verify_audit_chain(current_tenant()) IS NULL, (SELECT count(*) || ' events' FROM audit_event));
RESET ROLE;
\echo
SELECT n, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result, test, left(detail, 90) AS detail FROM results ORDER BY n;
SELECT count(*) FILTER (WHERE ok) || ' of ' || count(*) || ' checks pass' AS summary FROM results;
