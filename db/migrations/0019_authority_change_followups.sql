-- 0019  Changing a record type's authority is a controlled change with follow-up actions (decision 20 Dec 2026)
--   * a change to who may do an action (single operator <-> second person, or allowed / not allowed) is entered by
--     the ERP Controller as a PROVISIONAL change; the current setting stays in force meanwhile
--   * the change lists the impacted users and opens follow-up actions, e.g. single -> second person: every active
--     legal entity needs a requester (ERP MDM Manager) and an approver (ERP Controller), each impacted user's
--     authority is reviewed, and the approval workflow must exist for that action
--   * automatic follow-ups clear themselves when their condition holds (re-checked on demand); manual ones are
--     cleared by the ERP Controller with a note
--   * when every follow-up of a change is cleared, the change becomes EFFECTIVE and the new setting applies
--   * no new change on a setting while it has a provisional change; other settings may change meanwhile, each
--     becoming effective on its own
--   * md_action_policy is now changed only through this route
SET search_path = erp, public;

CREATE TABLE md_policy_change (
  change_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenant,
  change_no     bigint NOT NULL,
  record_type   text NOT NULL,
  action        text NOT NULL,
  from_allowed  boolean NOT NULL,
  from_authority text NOT NULL,
  to_allowed    boolean NOT NULL,
  to_authority  text NOT NULL CHECK (to_authority IN ('single', 'second_person')),
  reason        text NOT NULL CHECK (length(trim(reason)) >= 5),
  status        text NOT NULL DEFAULT 'provisional' CHECK (status IN ('provisional', 'effective', 'withdrawn')),
  requested_by  uuid NOT NULL,
  requested_at  timestamptz NOT NULL DEFAULT now(),
  closed_by     uuid,
  closed_at     timestamptz,
  FOREIGN KEY (tenant_id, record_type, action) REFERENCES md_action_policy (tenant_id, record_type, action),
  UNIQUE (tenant_id, change_no)
);
CREATE UNIQUE INDEX md_one_provisional ON md_policy_change (tenant_id, record_type, action) WHERE status = 'provisional';

CREATE TABLE md_followup (
  followup_id  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenant,
  change_id    uuid NOT NULL REFERENCES md_policy_change,
  seq          smallint NOT NULL,
  kind         text NOT NULL CHECK (kind IN ('requester', 'approver', 'operator', 'pending_requests', 'workflow', 'user_review')),
  le_id        uuid,
  user_id      uuid,
  task         text NOT NULL,
  auto         boolean NOT NULL,
  cleared      boolean NOT NULL DEFAULT false,
  cleared_by   uuid,
  cleared_at   timestamptz,
  note         text,
  UNIQUE (change_id, seq)
);

ALTER TABLE md_policy_change ENABLE ROW LEVEL SECURITY;  ALTER TABLE md_policy_change FORCE ROW LEVEL SECURITY;
ALTER TABLE md_followup ENABLE ROW LEVEL SECURITY;       ALTER TABLE md_followup FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON md_policy_change USING (tenant_id = current_tenant()) WITH CHECK (tenant_id = current_tenant());
CREATE POLICY tenant_isolation ON md_followup USING (tenant_id = current_tenant()) WITH CHECK (tenant_id = current_tenant());
GRANT SELECT ON md_policy_change, md_followup TO erp_app;
GRANT SELECT, INSERT, UPDATE ON md_policy_change, md_followup TO erp_system;
CREATE TRIGGER audit AFTER INSERT OR UPDATE ON md_policy_change FOR EACH ROW EXECUTE FUNCTION trg_audit('change_id');
CREATE TRIGGER audit AFTER INSERT OR UPDATE ON md_followup FOR EACH ROW EXECUTE FUNCTION trg_audit('change_id');

-- md_action_policy changes only through an effective change (erp_system)
REVOKE UPDATE ON md_action_policy FROM erp_app;
GRANT SELECT, UPDATE ON md_action_policy TO erp_system;
DROP TRIGGER policy_guard ON md_action_policy;

-- users who hold a permission in a legal entity (active users only)
CREATE FUNCTION holders(p_perm text, p_le uuid DEFAULT NULL) RETURNS TABLE (user_id uuid, le_id uuid)
LANGUAGE sql STABLE SET search_path = erp, public AS $$
  SELECT DISTINCT ur.user_id, ur.le_id
    FROM user_le_role ur JOIN role_permission rp ON rp.tenant_id = ur.tenant_id AND rp.role_code = ur.role AND rp.perm = p_perm
    JOIN app_user u ON u.user_id = ur.user_id AND u.active
   WHERE p_le IS NULL OR ur.le_id = p_le
$$;

-- is an automatic follow-up's condition met now?
CREATE FUNCTION followup_met(f md_followup, c md_policy_change) RETURNS boolean
LANGUAGE sql STABLE SET search_path = erp, public AS $$
  SELECT CASE f.kind
    WHEN 'requester' THEN EXISTS (SELECT 1 FROM holders('master.request', f.le_id))
    WHEN 'approver'  THEN EXISTS (SELECT 1 FROM holders('master.approve', f.le_id))
    WHEN 'operator'  THEN EXISTS (SELECT 1 FROM holders('master.manage', f.le_id))
    WHEN 'pending_requests' THEN NOT EXISTS (SELECT 1 FROM md_change_request r WHERE r.tenant_id = c.tenant_id AND r.record_type = c.record_type
                                               AND r.action = c.action AND r.status = 'pending')
    WHEN 'workflow' THEN c.action = 'delete'      -- the request-and-approval workflow exists for deletion; others come with their modules
    ELSE f.cleared END
$$;

-- re-check a change's automatic follow-ups; make it effective when all are cleared
CREATE FUNCTION refresh_policy_change(p_change uuid) RETURNS md_policy_change
LANGUAGE plpgsql SECURITY DEFINER SET search_path = erp, public AS $$
DECLARE c md_policy_change; f md_followup; v boolean;
BEGIN
  SELECT * INTO c FROM md_policy_change WHERE change_id = p_change FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'ERP-MDM-013: change not found'; END IF;
  IF c.status <> 'provisional' THEN RETURN c; END IF;
  FOR f IN SELECT * FROM md_followup WHERE change_id = p_change AND auto LOOP
    v := followup_met(f, c);
    IF v IS DISTINCT FROM f.cleared THEN
      UPDATE md_followup SET cleared = v, cleared_at = CASE WHEN v THEN now() END, cleared_by = NULL,
             note = CASE WHEN v THEN 'Condition met (checked automatically)' END
       WHERE followup_id = f.followup_id;
    END IF;
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM md_followup WHERE change_id = p_change AND NOT cleared) THEN
    UPDATE md_action_policy SET allowed = c.to_allowed, authority = c.to_authority,
           perm = CASE c.to_authority WHEN 'second_person' THEN 'master.request' ELSE 'master.manage' END,
           approve_perm = CASE c.to_authority WHEN 'second_person' THEN 'master.approve' END,
           note = format('Change %s effective %s: %s', c.change_no, to_char(now(), 'DD Mon YYYY'), c.reason)
     WHERE tenant_id = c.tenant_id AND record_type = c.record_type AND action = c.action;
    UPDATE md_policy_change SET status = 'effective', closed_at = now(), closed_by = current_app_user()
     WHERE change_id = p_change RETURNING * INTO c;
  END IF;
  RETURN c;
END $$;

CREATE FUNCTION propose_policy_change(p_type text, p_action text, p_allowed boolean, p_authority text, p_reason text)
RETURNS md_policy_change LANGUAGE plpgsql SECURITY DEFINER SET search_path = erp, public AS $$
DECLARE pol md_action_policy; c md_policy_change; n smallint := 0; r record; v_label text;
BEGIN
  IF NOT user_can_any_le(current_app_user(), 'master.approve') THEN
    RAISE EXCEPTION 'ERP-MDM-010: only the ERP Controller can change master-data authorities';
  END IF;
  SELECT * INTO pol FROM md_action_policy WHERE tenant_id = current_tenant() AND record_type = p_type AND action = p_action;
  IF NOT FOUND THEN RAISE EXCEPTION 'ERP-MDM-001: no such record type and action'; END IF;
  IF EXISTS (SELECT 1 FROM md_policy_change WHERE tenant_id = current_tenant() AND record_type = p_type AND action = p_action AND status = 'provisional') THEN
    RAISE EXCEPTION 'ERP-MDM-012: % · % already has a provisional change; clear its follow-up actions (or withdraw it) first', p_type, p_action;
  END IF;
  p_authority := coalesce(p_authority, pol.authority);
  IF (pol.allowed, pol.authority) = (p_allowed, p_authority) THEN RAISE EXCEPTION 'ERP-MDM-014: that is already the setting'; END IF;
  v_label := (SELECT name FROM md_record_type WHERE code = p_type) || ' · ' || p_action;

  INSERT INTO md_policy_change (tenant_id, change_no, record_type, action, from_allowed, from_authority, to_allowed, to_authority, reason, requested_by)
  VALUES (current_tenant(), coalesce((SELECT max(change_no) FROM md_policy_change WHERE tenant_id = current_tenant()), 0) + 1,
          p_type, p_action, pol.allowed, pol.authority, p_allowed, p_authority, trim(p_reason), current_app_user())
  RETURNING * INTO c;

  IF p_allowed AND p_authority = 'second_person' AND (pol.authority = 'single' OR NOT pol.allowed) THEN
    -- maker / checker: split the authority
    FOR r IN SELECT le_id, code FROM legal_entity WHERE active ORDER BY code LOOP
      n := n + 1; INSERT INTO md_followup (tenant_id, change_id, seq, kind, le_id, task, auto)
        VALUES (current_tenant(), c.change_id, n, 'requester', r.le_id, format('%s: give at least one person the ERP MDM Manager role (to raise requests)', r.code), true);
      n := n + 1; INSERT INTO md_followup (tenant_id, change_id, seq, kind, le_id, task, auto)
        VALUES (current_tenant(), c.change_id, n, 'approver', r.le_id, format('%s: give at least one other person the ERP Controller role (to approve)', r.code), true);
    END LOOP;
    n := n + 1; INSERT INTO md_followup (tenant_id, change_id, seq, kind, task, auto)
      VALUES (current_tenant(), c.change_id, n, 'workflow', format('The request-and-approval workflow must exist for "%s"', p_action), true);
    FOR r IN SELECT h.user_id, u.display_name, string_agg(e.code, ', ' ORDER BY e.code) les
               FROM holders('master.manage') h JOIN app_user u USING (user_id) JOIN legal_entity e ON e.le_id = h.le_id
              GROUP BY h.user_id, u.display_name ORDER BY u.display_name LOOP
      n := n + 1; INSERT INTO md_followup (tenant_id, change_id, seq, kind, user_id, task, auto)
        VALUES (current_tenant(), c.change_id, n, 'user_review', r.user_id,
                format('%s (%s) does %s alone today: decide whether they raise requests (ERP MDM Manager), approve (ERP Controller) or no longer do it, and adjust their roles', r.display_name, r.les, v_label), false);
    END LOOP;
  ELSIF p_allowed AND p_authority = 'single' THEN
    -- back to a single operator: open requests must be finished, and someone must hold the right
    n := n + 1; INSERT INTO md_followup (tenant_id, change_id, seq, kind, task, auto)
      VALUES (current_tenant(), c.change_id, n, 'pending_requests', format('Decide or cancel every pending %s request', v_label), true);
    FOR r IN SELECT le_id, code FROM legal_entity WHERE active ORDER BY code LOOP
      n := n + 1; INSERT INTO md_followup (tenant_id, change_id, seq, kind, le_id, task, auto)
        VALUES (current_tenant(), c.change_id, n, 'operator', r.le_id, format('%s: at least one person must hold the master-data right to do it alone', r.code), true);
    END LOOP;
    FOR r IN SELECT h.user_id, u.display_name, string_agg(DISTINCT e.code, ', ') les
               FROM (SELECT * FROM holders('master.request') UNION SELECT * FROM holders('master.approve')) h
               JOIN app_user u USING (user_id) JOIN legal_entity e ON e.le_id = h.le_id
              GROUP BY h.user_id, u.display_name ORDER BY u.display_name LOOP
      n := n + 1; INSERT INTO md_followup (tenant_id, change_id, seq, kind, user_id, task, auto)
        VALUES (current_tenant(), c.change_id, n, 'user_review', r.user_id,
                format('%s (%s) requests or approves %s today: confirm their roles once one operator does it alone', r.display_name, r.les, v_label), false);
    END LOOP;
  ELSE
    -- no longer allowed: open requests must be finished; everyone who did it is told
    n := n + 1; INSERT INTO md_followup (tenant_id, change_id, seq, kind, task, auto)
      VALUES (current_tenant(), c.change_id, n, 'pending_requests', format('Decide or cancel every pending %s request', v_label), true);
    FOR r IN SELECT h.user_id, u.display_name, string_agg(DISTINCT e.code, ', ') les
               FROM holders(pol.perm) h JOIN app_user u USING (user_id) JOIN legal_entity e ON e.le_id = h.le_id
              GROUP BY h.user_id, u.display_name ORDER BY u.display_name LOOP
      n := n + 1; INSERT INTO md_followup (tenant_id, change_id, seq, kind, user_id, task, auto)
        VALUES (current_tenant(), c.change_id, n, 'user_review', r.user_id,
                format('%s (%s) can do %s today: tell them it is no longer allowed', r.display_name, r.les, v_label), false);
    END LOOP;
  END IF;

  RETURN refresh_policy_change(c.change_id);
END $$;

CREATE FUNCTION clear_followup(p_followup uuid, p_note text) RETURNS md_policy_change
LANGUAGE plpgsql SECURITY DEFINER SET search_path = erp, public AS $$
DECLARE f md_followup;
BEGIN
  IF NOT user_can_any_le(current_app_user(), 'master.approve') THEN RAISE EXCEPTION 'ERP-MDM-010: only the ERP Controller clears follow-up actions'; END IF;
  SELECT * INTO f FROM md_followup WHERE followup_id = p_followup FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'ERP-MDM-013: follow-up not found'; END IF;
  IF f.auto THEN RAISE EXCEPTION 'ERP-MDM-015: this follow-up clears itself when its condition holds; fix the condition, then re-check'; END IF;
  IF coalesce(trim(p_note), '') = '' THEN RAISE EXCEPTION 'ERP-MDM-016: say what was done'; END IF;
  IF (SELECT status FROM md_policy_change WHERE change_id = f.change_id) <> 'provisional' THEN RAISE EXCEPTION 'ERP-MDM-017: the change is no longer provisional'; END IF;
  UPDATE md_followup SET cleared = true, cleared_by = current_app_user(), cleared_at = now(), note = trim(p_note) WHERE followup_id = p_followup;
  RETURN refresh_policy_change(f.change_id);
END $$;

CREATE FUNCTION withdraw_policy_change(p_change uuid, p_note text) RETURNS md_policy_change
LANGUAGE plpgsql SECURITY DEFINER SET search_path = erp, public AS $$
DECLARE c md_policy_change;
BEGIN
  IF NOT user_can_any_le(current_app_user(), 'master.approve') THEN RAISE EXCEPTION 'ERP-MDM-010: only the ERP Controller withdraws changes'; END IF;
  UPDATE md_policy_change SET status = 'withdrawn', closed_by = current_app_user(), closed_at = now(),
         reason = reason || ' | withdrawn: ' || coalesce(nullif(trim(p_note), ''), 'no note')
   WHERE change_id = p_change AND status = 'provisional' RETURNING * INTO c;
  IF NOT FOUND THEN RAISE EXCEPTION 'ERP-MDM-017: only a provisional change can be withdrawn'; END IF;
  RETURN c;
END $$;

-- re-check every provisional change (after roles are adjusted)
CREATE FUNCTION refresh_policy_changes() RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = erp, public AS $$
DECLARE c record; n integer := 0;
BEGIN
  FOR c IN SELECT change_id FROM md_policy_change WHERE tenant_id = current_tenant() AND status = 'provisional' ORDER BY change_no LOOP
    IF (refresh_policy_change(c.change_id)).status = 'effective' THEN n := n + 1; END IF;
  END LOOP;
  RETURN n;
END $$;

DO $$ DECLARE f text; BEGIN
  FOREACH f IN ARRAY ARRAY['refresh_policy_change(uuid)', 'propose_policy_change(text, text, boolean, text, text)',
                           'clear_followup(uuid, text)', 'withdraw_policy_change(uuid, text)', 'refresh_policy_changes()'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO erp_system', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO erp_app', f);
  END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION holders(text, uuid), followup_met(md_followup, md_policy_change) TO erp_app;
