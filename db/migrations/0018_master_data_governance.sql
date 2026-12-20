-- 0018  Master-data governance (decisions of 20 Dec 2026)
--   A. Roles: ERP MDM Manager (raises master-data requests) and ERP Controller (approves them). One person may
--      not hold both permissions in a legal entity.
--   B. Record-type register: every master-data record type with its actions (create / edit / deactivate /
--      activate / delete) and the authority each needs (single operator, or a second person). Record types are
--      added incrementally. To start: creation and changes by a single operator, deletion by a second person.
--   C. Change requests: a deletion is requested (with a reason) and executed only when the ERP Controller
--      approves it; the requester cannot approve. The app login can no longer delete these masters directly.
--   D. Validity dates on profit centres and cost centres, with roll-over (none / monthly / quarterly / yearly):
--      postings must fall inside the validity.
--   E. Deactivation is refused while unposted documents or a balance for the current fiscal year remain.
--   F. A definition is required when a segment, product group, department, catalogue entry or profit centre is
--      created or changed.
--   G. Retention: periods by statute; the longest applicable period governs.
--   H. Change history: md_history(object, code) returns who changed what, when, from what to what, the reason,
--      the approval request and the client address.
SET search_path = erp, public;

-- ------------------------------------------------------------------ A. roles
INSERT INTO permission VALUES
 ('master.request', 'Raise master-data change requests (ERP MDM Manager)', false),
 ('master.approve', 'Approve or reject master-data change requests (ERP Controller)', true)
ON CONFLICT DO NOTHING;
INSERT INTO sod_rule VALUES
 ('master.request', 'master.approve', 'block', 'Could request a master-data deletion and approve it themselves')
ON CONFLICT DO NOTHING;

CREATE OR REPLACE FUNCTION seed_governance_roles(p_tenant uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO role (tenant_id, code, name, is_system) VALUES
   (p_tenant, 'mdm_manager', 'ERP MDM Manager', true),
   (p_tenant, 'erp_controller', 'ERP Controller', true)
  ON CONFLICT DO NOTHING;
  INSERT INTO role_permission (tenant_id, role_code, perm)
  SELECT p_tenant, r, p FROM (VALUES
   ('mdm_manager', 'report.view'), ('mdm_manager', 'master.manage'), ('mdm_manager', 'master.request'),
   ('erp_controller', 'report.view'), ('erp_controller', 'master.approve')) v(r, p)
  ON CONFLICT DO NOTHING;
END $$;
SELECT seed_governance_roles(tenant_id) FROM tenant;
CREATE FUNCTION trg_tenant_governance() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_prev text := current_setting('app.tenant_id', true);
BEGIN
  -- set the new group up inside its own tenant context, then restore the caller's
  PERFORM set_config('app.tenant_id', NEW.tenant_id::text, true);
  PERFORM seed_governance_roles(NEW.tenant_id);
  PERFORM seed_md_policies(NEW.tenant_id);
  PERFORM set_config('app.tenant_id', coalesce(v_prev, ''), true);
  RETURN NULL;
END $$;

-- ------------------------------------------------------------------ B. record-type register
CREATE TABLE md_record_type (
  code        text PRIMARY KEY CHECK (code ~ '^[a-z][a-z_]{1,39}$'),
  name        text NOT NULL,
  description text NOT NULL,
  sort_order  smallint NOT NULL
);
INSERT INTO md_record_type VALUES
 ('legal_entity',    'Legal entity',     'A company, LLP or firm with its own PAN and books', 10),
 ('business_place',  'GSTIN',            'A GST registration (business place) of a legal entity', 20),
 ('plant',           'Plant',            'A site under a GSTIN, with a function', 30),
 ('segment',         'Segment',          'A type of business the group runs', 40),
 ('product_group',   'Product group',    'A product line of the group', 50),
 ('profit_centre',   'Profit centre',    'A line of business at a plant: plant + segment + product group', 60),
 ('department',      'Department',       'A functional area (letter) given by the group to legal entities', 70),
 ('catalogue_entry', 'Catalogue entry',  'A cost centre definition: department letter + number', 80),
 ('cost_centre',     'Cost centre',      'A catalogue entry allocated to a profit centre', 90),
 ('material_type',   'Material type',    'A class of material with number range and price control', 100),
 ('material',        'Material',         'A material master record', 110);

CREATE TABLE md_action_policy (
  tenant_id    uuid NOT NULL REFERENCES tenant,
  record_type  text NOT NULL REFERENCES md_record_type,
  action       text NOT NULL CHECK (action IN ('create', 'edit', 'deactivate', 'activate', 'delete')),
  allowed      boolean NOT NULL DEFAULT true,
  authority    text NOT NULL CHECK (authority IN ('single', 'second_person')),
  perm         text NOT NULL REFERENCES permission,          -- who may do it (single) or request it (second person)
  approve_perm text REFERENCES permission,                    -- who approves (second person)
  note         text,
  PRIMARY KEY (tenant_id, record_type, action),
  CHECK (authority = 'single' OR approve_perm IS NOT NULL)
);
ALTER TABLE md_action_policy ENABLE ROW LEVEL SECURITY;
ALTER TABLE md_action_policy FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON md_action_policy USING (tenant_id = current_tenant()) WITH CHECK (tenant_id = current_tenant());
GRANT SELECT ON md_record_type TO erp_app;
GRANT SELECT, UPDATE ON md_action_policy TO erp_app;
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON md_action_policy FOR EACH ROW EXECUTE FUNCTION trg_audit('record_type');

CREATE FUNCTION seed_md_policies(p_tenant uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO md_action_policy (tenant_id, record_type, action, authority, perm, approve_perm, note)
  SELECT p_tenant, t.code, a.action,
         CASE a.action WHEN 'delete' THEN 'second_person' ELSE 'single' END,
         CASE a.action WHEN 'delete' THEN 'master.request' ELSE 'master.manage' END,
         CASE a.action WHEN 'delete' THEN 'master.approve' END,
         CASE a.action WHEN 'create' THEN 'One operator creates (decision 20 Dec 2026)'
                       WHEN 'delete' THEN 'ERP MDM Manager requests, ERP Controller approves (decision 20 Dec 2026)'
                       ELSE 'One operator for now; to be reviewed against industry practice as modules are built' END
    FROM md_record_type t
   CROSS JOIN (VALUES ('create'), ('edit'), ('deactivate'), ('activate'), ('delete')) a(action)
  ON CONFLICT DO NOTHING;
END $$;
SELECT seed_md_policies(tenant_id) FROM tenant;
GRANT INSERT ON md_action_policy TO erp_system;
GRANT INSERT ON role, role_permission TO erp_system;
ALTER FUNCTION trg_tenant_governance() OWNER TO erp_system;
ALTER FUNCTION trg_tenant_governance() SECURITY DEFINER;
ALTER FUNCTION trg_tenant_governance() SET search_path = erp, public;
CREATE TRIGGER default_governance AFTER INSERT ON tenant FOR EACH ROW EXECUTE FUNCTION trg_tenant_governance();

-- only the ERP Controller may change who approves what
CREATE FUNCTION trg_policy_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = erp, public AS $$
BEGIN
  IF NOT user_can_any_le(current_app_user(), 'master.approve') THEN
    RAISE EXCEPTION 'ERP-MDM-010: only the ERP Controller can change master-data authorities';
  END IF;
  IF NEW.authority = 'second_person' AND NEW.approve_perm IS NULL THEN NEW.approve_perm := 'master.approve'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER policy_guard BEFORE UPDATE ON md_action_policy FOR EACH ROW EXECUTE FUNCTION trg_policy_guard();

-- ------------------------------------------------------------------ C. change requests
CREATE TABLE md_change_request (
  request_id    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenant,
  request_no    bigint NOT NULL,
  record_type   text NOT NULL REFERENCES md_record_type,
  record_code   text NOT NULL,
  action        text NOT NULL CHECK (action IN ('delete')),       -- further actions are added as authorities are decided
  reason        text NOT NULL CHECK (length(trim(reason)) >= 5),
  impact        jsonb,                                            -- what goes with it, as seen when requested
  status        text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled', 'failed')),
  requested_by  uuid NOT NULL,
  requested_at  timestamptz NOT NULL DEFAULT now(),
  decided_by    uuid,
  decided_at    timestamptz,
  decision_note text,
  error         text,
  UNIQUE (tenant_id, request_no),
  CHECK (decided_by IS NULL OR decided_by <> requested_by)
);
CREATE UNIQUE INDEX md_one_pending ON md_change_request (tenant_id, record_type, record_code, action) WHERE status = 'pending';
ALTER TABLE md_change_request ENABLE ROW LEVEL SECURITY;
ALTER TABLE md_change_request FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON md_change_request USING (tenant_id = current_tenant()) WITH CHECK (tenant_id = current_tenant());
GRANT SELECT ON md_change_request TO erp_app;
GRANT SELECT, INSERT, UPDATE ON md_change_request TO erp_system;
CREATE TRIGGER audit AFTER INSERT OR UPDATE ON md_change_request FOR EACH ROW EXECUTE FUNCTION trg_audit('request_id');

CREATE FUNCTION md_policy(p_type text, p_action text) RETURNS md_action_policy LANGUAGE sql STABLE SET search_path = erp, public AS $$
  SELECT * FROM md_action_policy WHERE tenant_id = current_tenant() AND record_type = p_type AND action = p_action
$$;
GRANT EXECUTE ON FUNCTION md_policy(text, text) TO erp_app;

-- the deletions themselves; runs only inside an approved request (owned by erp_system, which alone may delete)
CREATE FUNCTION md_execute_delete(p_type text, p_code text) RETURNS void LANGUAGE plpgsql SET search_path = erp, public AS $$
DECLARE v_block text;
BEGIN
  v_block := org_blockers_text(p_type, p_code, 'delete');
  IF v_block IS NOT NULL THEN RAISE EXCEPTION 'ERP-ORG-030: roll back first: %', v_block; END IF;
  CASE p_type
    WHEN 'legal_entity' THEN
      DELETE FROM period_status WHERE le_id = (SELECT le_id FROM legal_entity WHERE code = p_code);
      DELETE FROM fiscal_period WHERE le_id = (SELECT le_id FROM legal_entity WHERE code = p_code);
      DELETE FROM profit_centre_le WHERE le_id = (SELECT le_id FROM legal_entity WHERE code = p_code);
      DELETE FROM legal_entity WHERE code = p_code;
    WHEN 'business_place' THEN DELETE FROM business_place WHERE code = p_code;
    WHEN 'plant' THEN
      DELETE FROM plant_department WHERE plant_id = (SELECT plant_id FROM plant WHERE code = p_code);
      DELETE FROM plant WHERE code = p_code;
    WHEN 'segment' THEN DELETE FROM segment WHERE kind = 'unit' AND code = p_code;
    WHEN 'product_group' THEN DELETE FROM segment WHERE kind = 'product' AND code = p_code;
    WHEN 'profit_centre' THEN DELETE FROM profit_centre WHERE code = p_code;
    WHEN 'cost_centre' THEN DELETE FROM cost_centre WHERE code = p_code;
    WHEN 'department' THEN
      DELETE FROM le_department WHERE letter = p_code;
      DELETE FROM cc_department WHERE letter = p_code;
    WHEN 'catalogue_entry' THEN DELETE FROM cc_template WHERE letter = left(p_code, 1) AND num = right(p_code, 2);
    ELSE RAISE EXCEPTION 'ERP-MDM-004: deleting % is not provided for yet', p_type;
  END CASE;
  IF NOT FOUND THEN RAISE EXCEPTION 'ERP-ORG-031: % % not found', p_type, p_code; END IF;
END $$;

CREATE FUNCTION request_md_change(p_type text, p_code text, p_action text, p_reason text) RETURNS md_change_request
LANGUAGE plpgsql SECURITY DEFINER SET search_path = erp, public AS $$
DECLARE pol md_action_policy; r md_change_request; v_block text;
BEGIN
  pol := md_policy(p_type, p_action);
  IF pol.record_type IS NULL OR NOT pol.allowed THEN RAISE EXCEPTION 'ERP-MDM-001: % of % is not allowed', p_action, p_type; END IF;
  IF pol.authority <> 'second_person' THEN RAISE EXCEPTION 'ERP-MDM-002: % of % needs no approval; do it directly', p_action, p_type; END IF;
  IF NOT user_can_any_le(current_app_user(), pol.perm) THEN
    RAISE EXCEPTION 'ERP-MDM-003: raising this request needs %, held by the ERP MDM Manager', pol.perm;
  END IF;
  IF p_action = 'delete' THEN
    v_block := org_blockers_text(p_type, p_code, 'delete');
    IF v_block IS NOT NULL THEN RAISE EXCEPTION 'ERP-ORG-030: roll back first: %', v_block; END IF;
  END IF;
  INSERT INTO md_change_request (tenant_id, request_no, record_type, record_code, action, reason, impact, requested_by)
  VALUES (current_tenant(),
          coalesce((SELECT max(request_no) FROM md_change_request WHERE tenant_id = current_tenant()), 0) + 1,
          p_type, p_code, p_action, trim(p_reason),
          (SELECT jsonb_agg(to_jsonb(i)) FROM org_impact(p_type, p_code, p_action) i),
          current_app_user())
  RETURNING * INTO r;
  RETURN r;
END $$;

CREATE FUNCTION decide_md_change(p_request uuid, p_approve boolean, p_note text) RETURNS md_change_request
LANGUAGE plpgsql SECURITY DEFINER SET search_path = erp, public AS $$
DECLARE r md_change_request; pol md_action_policy;
BEGIN
  SELECT * INTO r FROM md_change_request WHERE request_id = p_request FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'ERP-MDM-005: request not found'; END IF;
  IF r.status <> 'pending' THEN RAISE EXCEPTION 'ERP-MDM-006: request % is already %', r.request_no, r.status; END IF;
  pol := md_policy(r.record_type, r.action);
  IF NOT user_can_any_le(current_app_user(), pol.approve_perm) THEN
    RAISE EXCEPTION 'ERP-MDM-007: deciding needs %, held by the ERP Controller', pol.approve_perm;
  END IF;
  IF r.requested_by = current_app_user() THEN RAISE EXCEPTION 'ERP-MDM-008: you raised this request; another person must decide it'; END IF;
  IF NOT p_approve THEN
    IF coalesce(trim(p_note), '') = '' THEN RAISE EXCEPTION 'ERP-MDM-009: give a reason for rejecting'; END IF;
    UPDATE md_change_request SET status = 'rejected', decided_by = current_app_user(), decided_at = now(), decision_note = trim(p_note)
     WHERE request_id = p_request RETURNING * INTO r;
    RETURN r;
  END IF;
  PERFORM set_config('erp.audit_reason', format('Request %s: %s', r.request_no, r.reason), true);
  BEGIN
    PERFORM md_execute_delete(r.record_type, r.record_code);
    UPDATE md_change_request SET status = 'approved', decided_by = current_app_user(), decided_at = now(), decision_note = nullif(trim(p_note), '')
     WHERE request_id = p_request RETURNING * INTO r;
  EXCEPTION WHEN OTHERS THEN
    UPDATE md_change_request SET status = 'failed', decided_by = current_app_user(), decided_at = now(),
           decision_note = nullif(trim(p_note), ''), error = SQLERRM
     WHERE request_id = p_request RETURNING * INTO r;
  END;
  PERFORM set_config('erp.audit_reason', '', true);
  RETURN r;
END $$;

CREATE FUNCTION cancel_md_change(p_request uuid) RETURNS md_change_request
LANGUAGE plpgsql SECURITY DEFINER SET search_path = erp, public AS $$
DECLARE r md_change_request;
BEGIN
  UPDATE md_change_request SET status = 'cancelled', decided_at = now()
   WHERE request_id = p_request AND status = 'pending' AND requested_by = current_app_user()
  RETURNING * INTO r;
  IF NOT FOUND THEN RAISE EXCEPTION 'ERP-MDM-011: only your own pending request can be cancelled'; END IF;
  RETURN r;
END $$;

ALTER FUNCTION md_execute_delete(text, text) OWNER TO erp_system;
ALTER FUNCTION request_md_change(text, text, text, text) OWNER TO erp_system;
ALTER FUNCTION decide_md_change(uuid, boolean, text) OWNER TO erp_system;
ALTER FUNCTION cancel_md_change(uuid) OWNER TO erp_system;
REVOKE ALL ON FUNCTION md_execute_delete(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION request_md_change(text, text, text, text), decide_md_change(uuid, boolean, text), cancel_md_change(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION request_md_change(text, text, text, text), decide_md_change(uuid, boolean, text), cancel_md_change(uuid) TO erp_app;

-- the app login no longer deletes these masters; erp_system (only through an approved request) does
REVOKE DELETE ON legal_entity, business_place, plant, segment, profit_centre, cost_centre, cc_department, cc_template FROM erp_app;
GRANT DELETE ON legal_entity, business_place, plant, segment, profit_centre, cost_centre, cc_department, cc_template,
             plant_department, le_department, period_status, fiscal_period, profit_centre_le TO erp_system;
REVOKE EXECUTE ON FUNCTION delete_legal_entity(uuid) FROM PUBLIC, erp_app;

-- ------------------------------------------------------------------ D. validity dates with roll-over
ALTER TABLE profit_centre ADD COLUMN valid_from date NOT NULL DEFAULT DATE '2000-04-01',
                          ADD COLUMN valid_to date,
                          ADD COLUMN renew text NOT NULL DEFAULT 'none' CHECK (renew IN ('none', 'monthly', 'quarterly', 'yearly')),
                          ADD CONSTRAINT pc_validity CHECK (valid_to IS NULL OR valid_to >= valid_from),
                          ADD CONSTRAINT pc_renew_needs_end CHECK (renew = 'none' OR valid_to IS NOT NULL);
ALTER TABLE cost_centre   ADD COLUMN valid_from date NOT NULL DEFAULT DATE '2000-04-01',
                          ADD COLUMN valid_to date,
                          ADD COLUMN renew text NOT NULL DEFAULT 'none' CHECK (renew IN ('none', 'monthly', 'quarterly', 'yearly')),
                          ADD CONSTRAINT cc_validity CHECK (valid_to IS NULL OR valid_to >= valid_from),
                          ADD CONSTRAINT cc_renew_needs_end CHECK (renew = 'none' OR valid_to IS NOT NULL);

CREATE FUNCTION renew_step(p_renew text) RETURNS interval LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p_renew WHEN 'monthly' THEN interval '1 month' WHEN 'quarterly' THEN interval '3 months'
                      WHEN 'yearly' THEN interval '1 year' END
$$;

-- roll-over: every validity that ends on or before p_as_of and repeats is extended until it covers p_as_of
CREATE FUNCTION rollover_validity(p_as_of date DEFAULT current_date) RETURNS TABLE (object text, code text, valid_to date)
LANGUAGE plpgsql SET search_path = erp, public AS $$
#variable_conflict use_column
DECLARE r record; v date;
BEGIN
  IF NOT user_can_any_le(current_app_user(), 'master.manage') THEN RAISE EXCEPTION 'ERP-ORG-015: master.manage needed'; END IF;
  FOR r IN SELECT 'profit_centre' AS obj, x.pc_id AS id, x.code, x.valid_to, x.renew FROM profit_centre x
            WHERE x.renew <> 'none' AND x.valid_to < p_as_of AND NOT x.blocked
           UNION ALL
           SELECT 'cost_centre', x.cc_id, x.code, x.valid_to, x.renew FROM cost_centre x
            WHERE x.renew <> 'none' AND x.valid_to < p_as_of AND NOT x.blocked LOOP
    v := r.valid_to;
    WHILE v < p_as_of LOOP v := (v + renew_step(r.renew))::date; END LOOP;
    IF r.obj = 'profit_centre' THEN UPDATE profit_centre SET valid_to = v WHERE pc_id = r.id;
    ELSE UPDATE cost_centre SET valid_to = v WHERE cc_id = r.id; END IF;
    object := r.obj; code := r.code; valid_to := v; RETURN NEXT;
  END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION rollover_validity(date) TO erp_app;

-- a posting date must fall inside the validity of the line's profit centre and cost centre
CREATE FUNCTION trg_line_validity() RETURNS trigger LANGUAGE plpgsql SET search_path = erp, public AS $$
DECLARE v_date date; v text;
BEGIN
  SELECT posting_date INTO v_date FROM journal_header WHERE doc_id = NEW.doc_id;
  SELECT string_agg(code, ', ') INTO v FROM (
    SELECT code FROM profit_centre WHERE pc_id = NEW.pc_id AND (v_date < valid_from OR v_date > coalesce(valid_to, 'infinity'))
    UNION ALL
    SELECT code FROM cost_centre WHERE cc_id = NEW.cc_id AND (v_date < valid_from OR v_date > coalesce(valid_to, 'infinity'))) x;
  IF v IS NOT NULL THEN
    RAISE EXCEPTION 'ERP-FI-027: % is not valid on the posting date %', v, v_date;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER line_validity BEFORE INSERT OR UPDATE OF pc_id, cc_id ON journal_line FOR EACH ROW EXECUTE FUNCTION trg_line_validity();

CREATE FUNCTION trg_header_validity() RETURNS trigger LANGUAGE plpgsql SET search_path = erp, public AS $$
DECLARE v text;
BEGIN
  SELECT string_agg(DISTINCT x.code, ', ') INTO v FROM journal_line l
    JOIN LATERAL (SELECT code FROM profit_centre WHERE pc_id = l.pc_id AND (NEW.posting_date < valid_from OR NEW.posting_date > coalesce(valid_to, 'infinity'))
                  UNION ALL
                  SELECT code FROM cost_centre WHERE cc_id = l.cc_id AND (NEW.posting_date < valid_from OR NEW.posting_date > coalesce(valid_to, 'infinity'))) x ON true
   WHERE l.doc_id = NEW.doc_id;
  IF v IS NOT NULL THEN RAISE EXCEPTION 'ERP-FI-027: % is not valid on the posting date %', v, NEW.posting_date; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER header_validity BEFORE UPDATE OF posting_date ON journal_header FOR EACH ROW EXECUTE FUNCTION trg_header_validity();

-- ------------------------------------------------------------------ E. open items before deactivation
CREATE FUNCTION open_items_text(p_object text, p_id uuid) RETURNS text LANGUAGE sql STABLE SET search_path = erp, public AS $$
  WITH lines AS (
    SELECT l.*, h.status, h.posting_date, h.fiscal_year
      FROM journal_line l JOIN journal_header h ON h.doc_id = l.doc_id
     WHERE CASE p_object WHEN 'profit_centre' THEN l.pc_id = p_id WHEN 'cost_centre' THEN l.cc_id = p_id
                         WHEN 'business_place' THEN l.bplace_id = p_id WHEN 'legal_entity' THEN l.le_id = p_id END),
  unposted AS (SELECT count(DISTINCT doc_id) n FROM lines WHERE status IN ('draft', 'submitted', 'rejected')),
  bal AS (SELECT sum(CASE dc WHEN 'D' THEN amount_local ELSE -amount_local END) b FROM lines
           WHERE status = 'posted' AND posting_date >= make_date(extract(year FROM current_date - interval '3 months')::int, 4, 1))
  SELECT nullif(concat_ws('; ',
           CASE WHEN (SELECT n FROM unposted) > 0 THEN (SELECT n FROM unposted) || ' unposted document(s): post, discard or move them' END,
           CASE WHEN p_object IN ('profit_centre', 'cost_centre') AND coalesce((SELECT b FROM bal), 0) <> 0
                THEN 'a balance of ' || to_char((SELECT b FROM bal), 'FM99,99,99,99,990.00') || ' in the current fiscal year: settle or transfer it' END), '')
$$;
GRANT EXECUTE ON FUNCTION open_items_text(text, uuid) TO erp_app;

CREATE FUNCTION trg_open_items() RETURNS trigger LANGUAGE plpgsql SET search_path = erp, public AS $$
DECLARE v text;
BEGIN
  IF TG_TABLE_NAME = 'profit_centre' THEN
    IF NOT (NOT OLD.blocked AND NEW.blocked) THEN RETURN NEW; END IF;
    v := open_items_text('profit_centre', NEW.pc_id);
  ELSIF TG_TABLE_NAME = 'cost_centre' THEN
    IF NOT (NOT OLD.blocked AND NEW.blocked) THEN RETURN NEW; END IF;
    v := open_items_text('cost_centre', NEW.cc_id);
  ELSIF TG_TABLE_NAME = 'legal_entity' THEN
    IF NOT (OLD.active AND NOT NEW.active) THEN RETURN NEW; END IF;
    v := open_items_text('legal_entity', NEW.le_id);
  ELSE
    IF NOT (OLD.active AND NOT NEW.active) THEN RETURN NEW; END IF;
    v := open_items_text('business_place', NEW.bplace_id);
  END IF;
  IF v IS NOT NULL THEN
    RAISE EXCEPTION 'ERP-ORG-053: % cannot be deactivated while it has %', NEW.code, v;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER open_items BEFORE UPDATE OF blocked ON profit_centre FOR EACH ROW EXECUTE FUNCTION trg_open_items();
CREATE TRIGGER open_items BEFORE UPDATE OF blocked ON cost_centre FOR EACH ROW EXECUTE FUNCTION trg_open_items();
CREATE TRIGGER open_items BEFORE UPDATE OF active ON business_place FOR EACH ROW EXECUTE FUNCTION trg_open_items();
CREATE TRIGGER open_items BEFORE UPDATE OF active ON legal_entity FOR EACH ROW EXECUTE FUNCTION trg_open_items();

-- ------------------------------------------------------------------ F. definitions required
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM segment WHERE coalesce(trim(description), '') = '')
     OR EXISTS (SELECT 1 FROM cc_department WHERE coalesce(trim(description), '') = '')
     OR EXISTS (SELECT 1 FROM cc_template WHERE coalesce(trim(description), '') = '')
     OR EXISTS (SELECT 1 FROM profit_centre WHERE coalesce(trim(description), '') = '') THEN
    RAISE EXCEPTION 'records without a definition exist; fill them in before this migration';
  END IF;
END $$;
ALTER TABLE segment       ADD CONSTRAINT segment_definition CHECK (description IS NOT NULL AND length(trim(description)) >= 3);
ALTER TABLE cc_department ADD CONSTRAINT department_definition CHECK (description IS NOT NULL AND length(trim(description)) >= 3);
ALTER TABLE cc_template   ADD CONSTRAINT entry_definition CHECK (description IS NOT NULL AND length(trim(description)) >= 3);
ALTER TABLE profit_centre ADD CONSTRAINT pc_definition CHECK (description IS NOT NULL AND length(trim(description)) >= 3);

-- new groups get their standard departments with definitions
CREATE OR REPLACE FUNCTION seed_cc_departments(p_tenant uuid) RETURNS void LANGUAGE sql
  SET search_path = erp, public AS $$
  INSERT INTO cc_department (tenant_id, letter, name, sort_order, description) VALUES
   (p_tenant,'A','Administration',1,'Running the site and the office: administration, security, housekeeping.'),
   (p_tenant,'B','Business operations',2,'Core operations of the plant or desk: production lines, laboratory, maintenance, trading.'),
   (p_tenant,'C','CSR',3,'Corporate social responsibility spend and programmes.'),
   (p_tenant,'D','Finance & accounts',4,'Accounting, treasury, taxation and statutory compliance.'),
   (p_tenant,'E','Human resources',5,'People: hiring, payroll, training, welfare.'),
   (p_tenant,'F','Information technology',6,'Systems, licences, networks and IT support.'),
   (p_tenant,'G','Legal & compliance',7,'Company secretarial, legal, contracts and licences.'),
   (p_tenant,'H','Logistics & supply chain',8,'Inward and outward logistics, weighbridge, stores and warehousing.'),
   (p_tenant,'I','Management',9,'Directors and senior management.'),
   (p_tenant,'J','Marketing & advertisement',10,'Brand, advertising and trade promotion.'),
   (p_tenant,'K','Packaging',11,'Filling and packing of finished goods.'),
   (p_tenant,'O','Sales',15,'Sales team, distributors and order booking.')
  ON CONFLICT DO NOTHING
$$;

-- ------------------------------------------------------------------ G. retention
CREATE TABLE retention_rule (
  code        text PRIMARY KEY,
  statute     text NOT NULL,
  records     text NOT NULL,
  period      text NOT NULL,
  years       smallint NOT NULL,          -- years after the end of the financial year the records belong to
  note        text
);
INSERT INTO retention_rule VALUES
 ('companies_128', 'Companies Act 2013, section 128(5)', 'Books of account and vouchers of a company',
  '8 financial years immediately preceding the current financial year', 8, 'Longer if an investigation is ordered'),
 ('cgst_36', 'CGST Act 2017, section 36; CGST Rules, rule 56', 'Books and records of a GST-registered person',
  '72 months from the due date of the annual return for the year', 7, 'About 7 years after year end; one year after an appeal or proceeding is finally disposed of, if later'),
 ('income_tax_2025', 'Income-tax Act 2025, section 62 and its rules', 'Books of account and documents',
  'Period specified in the rules (draft rule 46: 7 tax years after the tax year; longer where assessments reopen)', 7, 'Confirm the notified period with the CA');
GRANT SELECT ON retention_rule TO erp_app;
CREATE VIEW v_retention WITH (security_invoker = true) AS
SELECT max(years)::int AS years_after_year_end,
       (SELECT string_agg(statute, '; ' ORDER BY years DESC) FROM retention_rule WHERE years = (SELECT max(years) FROM retention_rule)) AS governed_by
  FROM retention_rule;
GRANT SELECT ON v_retention TO erp_app;

-- ------------------------------------------------------------------ H. change history
CREATE FUNCTION md_history(p_object text, p_code text)
RETURNS TABLE (seq bigint, at timestamptz, action text, by_user text, field text, old_value text, new_value text,
               reason text, request_no bigint, client_ip text)
LANGUAGE plpgsql STABLE SET search_path = erp, public AS $$
#variable_conflict use_column
DECLARE v_table text; v_key text;
BEGIN
  CASE p_object
    WHEN 'legal_entity' THEN v_table := 'legal_entity'; SELECT le_id::text INTO v_key FROM legal_entity WHERE code = p_code;
    WHEN 'business_place' THEN v_table := 'business_place'; SELECT bplace_id::text INTO v_key FROM business_place WHERE code = p_code;
    WHEN 'plant' THEN v_table := 'plant'; SELECT plant_id::text INTO v_key FROM plant WHERE code = p_code;
    WHEN 'segment' THEN v_table := 'segment'; SELECT segment_id::text INTO v_key FROM segment WHERE kind = 'unit' AND code = p_code;
    WHEN 'product_group' THEN v_table := 'segment'; SELECT segment_id::text INTO v_key FROM segment WHERE kind = 'product' AND code = p_code;
    WHEN 'profit_centre' THEN v_table := 'profit_centre'; SELECT pc_id::text INTO v_key FROM profit_centre WHERE code = p_code;
    WHEN 'cost_centre' THEN v_table := 'cost_centre'; SELECT cc_id::text INTO v_key FROM cost_centre WHERE code = p_code;
    WHEN 'department' THEN v_table := 'cc_department'; v_key := p_code;
    WHEN 'catalogue_entry' THEN v_table := 'cc_template'; v_key := right(p_code, 2);
    ELSE RAISE EXCEPTION 'ERP-ORG-051: unknown object %', p_object;
  END CASE;
  RETURN QUERY
  WITH ev AS (
    SELECT e.* FROM audit_event e
     WHERE e.table_name = v_table
       AND (e.record_key = v_key OR (v_key IS NULL AND (e.before_val->>'code' = p_code OR e.after_val->>'code' = p_code)))
       AND (p_object <> 'catalogue_entry' OR coalesce(e.after_val->>'letter', e.before_val->>'letter') = left(p_code, 1))),
  diff AS (
    SELECT ev.seq, ev.occurred_at, ev.action, ev.user_id, ev.reason, ev.client_ip, k.key AS field,
           ev.before_val->>k.key AS old_value, ev.after_val->>k.key AS new_value
      FROM ev, LATERAL (SELECT jsonb_object_keys(coalesce(ev.after_val, '{}') || coalesce(ev.before_val, '{}')) AS key) k
     WHERE (ev.before_val->k.key) IS DISTINCT FROM (ev.after_val->k.key)
       AND NOT (ev.before_val IS NULL AND jsonb_typeof(ev.after_val->k.key) = 'null')      -- a new record: show only what was filled in
       AND NOT (ev.after_val IS NULL AND jsonb_typeof(ev.before_val->k.key) = 'null')
       AND k.key NOT IN ('tenant_id', 'updated_at', 'created_at'))
  SELECT d.seq, d.occurred_at, d.action, coalesce(u.display_name, d.user_id::text), d.field, d.old_value, d.new_value,
         d.reason, (regexp_match(d.reason, '^Request (\d+):'))[1]::bigint, host(d.client_ip)
    FROM diff d LEFT JOIN app_user u ON u.user_id = d.user_id
   ORDER BY d.seq DESC, d.field;
END $$;
GRANT EXECUTE ON FUNCTION md_history(text, text) TO erp_app;
