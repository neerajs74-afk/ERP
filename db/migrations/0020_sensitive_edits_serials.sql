-- 0020  Sensitive-field approval, record serial numbers (decisions of 20 Dec 2026)
--   * every field of a master record type is classed sensitive or not (md_field_class); the list grows during development
--   * where a record type's "edit" authority is second person, a save that changes sensitive fields keeps the current values
--     live and raises a pending change request with the new values; the other fields are saved at once (single operator)
--   * the same for deactivate / activate where those authorities are second person
--   * the maker can amend their own pending request (it is resubmitted); nobody else can change that record's sensitive
--     fields meanwhile; the approver only approves or rejects, and never their own request
--   * every master record gets a serial number per record type that is never reused: a deleted record leaves a gap that
--     the gap report explains from the history; codes of master records may be used again later (a profit centre or cost
--     centre can be re-created), the serial tells the records apart. Transaction numbers are never reused (unchanged).
SET search_path = erp, public;

/* ------------------------------------------------------------ record types: table, key, status column */
CREATE FUNCTION md_table(p_type text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p_type WHEN 'legal_entity' THEN 'legal_entity' WHEN 'business_place' THEN 'business_place' WHEN 'plant' THEN 'plant'
    WHEN 'segment' THEN 'segment' WHEN 'product_group' THEN 'segment' WHEN 'profit_centre' THEN 'profit_centre' WHEN 'cost_centre' THEN 'cost_centre'
    WHEN 'department' THEN 'cc_department' WHEN 'catalogue_entry' THEN 'cc_template' WHEN 'material_type' THEN 'material_type'
    WHEN 'material' THEN 'material' END
$$;
-- the WHERE clause that finds one record by its code ($1)
CREATE FUNCTION md_where(p_type text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p_type WHEN 'segment' THEN $w$kind = 'unit' AND code = $1$w$ WHEN 'product_group' THEN $w$kind = 'product' AND code = $1$w$
    WHEN 'department' THEN 'letter = $1' WHEN 'catalogue_entry' THEN 'letter = left($1, 1) AND num = substr($1, 2)'
    ELSE 'code = $1' END
$$;
-- the code of a record from its row (json)
CREATE FUNCTION md_code_of(p_type text, r jsonb) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p_type WHEN 'department' THEN r->>'letter' WHEN 'catalogue_entry' THEN (r->>'letter') || (r->>'num') ELSE r->>'code' END
$$;
CREATE FUNCTION md_type_of(p_table text, r jsonb) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p_table WHEN 'segment' THEN CASE r->>'kind' WHEN 'unit' THEN 'segment' ELSE 'product_group' END
    WHEN 'cc_department' THEN 'department' WHEN 'cc_template' THEN 'catalogue_entry' ELSE p_table END
$$;
GRANT EXECUTE ON FUNCTION md_table(text), md_where(text), md_code_of(text, jsonb), md_type_of(text, jsonb) TO erp_app;

/* ------------------------------------------------------------ field classification */
CREATE TABLE md_field_class (
  record_type text NOT NULL REFERENCES md_record_type,
  field       text NOT NULL,
  label       text NOT NULL,
  sensitive   boolean NOT NULL,
  sort_order  smallint NOT NULL,
  PRIMARY KEY (record_type, field)
);
GRANT SELECT ON md_field_class TO erp_app, erp_system;

INSERT INTO md_field_class (record_type, field, label, sensitive, sort_order)
SELECT t, f, l, s, row_number() OVER (PARTITION BY t ORDER BY ord) FROM (VALUES
  -- legal entity: identity, tax, books and places of business are sensitive (name and addresses by decision of 20 Dec 2026)
  ('legal_entity', 'code', 'Code', true, 1), ('legal_entity', 'short_code', 'Short code', true, 2), ('legal_entity', 'name', 'Legal name', true, 3),
  ('legal_entity', 'pan', 'PAN', true, 4), ('legal_entity', 'tan', 'TAN', true, 5), ('legal_entity', 'registration_no', 'CIN / registration no.', true, 6),
  ('legal_entity', 'entity_type', 'Entity type', true, 7), ('legal_entity', 'incorporation_date', 'Incorporation date', true, 8),
  ('legal_entity', 'local_currency', 'Local currency', true, 9), ('legal_entity', 'independent_rollout', 'Independent rollout', true, 10),
  ('legal_entity', 'cutover_date', 'Cutover date', true, 11), ('legal_entity', 'retained_earnings_acct', 'Retained-earnings account', true, 12),
  ('legal_entity', 'jv_threshold_inr', 'JV approval threshold', true, 13), ('legal_entity', 'approval_mode', 'Approval mode', true, 14),
  ('legal_entity', 'reg_address_id', 'Registered address', true, 15), ('legal_entity', 'corp_address_id', 'Corporate address', true, 16),
  ('legal_entity', 'contact_name', 'Contact person', false, 17), ('legal_entity', 'contact_designation', 'Contact designation', false, 18),
  ('legal_entity', 'contact_email', 'Contact email', false, 19), ('legal_entity', 'contact_phone', 'Contact phone', false, 20),
  ('legal_entity', 'website', 'Website', false, 21),
  ('business_place', 'code', 'Code', true, 1), ('business_place', 'le_id', 'Legal entity', true, 2), ('business_place', 'gstin', 'GSTIN', true, 3),
  ('business_place', 'state_code', 'State', true, 4), ('business_place', 'tds_section', 'TDS section', true, 5),
  ('business_place', 'address_id', 'Principal place of business', true, 6),
  ('business_place', 'name', 'Name', false, 7), ('business_place', 'sap_code', 'SAP code', false, 8),
  ('plant', 'code', 'Code', true, 1), ('plant', 'le_id', 'Legal entity', true, 2), ('plant', 'bplace_id', 'GSTIN', true, 3),
  ('plant', 'function', 'Function', true, 4), ('plant', 'address_id', 'Address (place of business)', true, 5),
  ('plant', 'name', 'Name', false, 6), ('plant', 'contact_name', 'Contact person', false, 7), ('plant', 'contact_phone', 'Contact phone', false, 8),
  ('segment', 'code', 'Code', true, 1), ('segment', 'kind', 'Kind', true, 2), ('segment', 'name', 'Name', false, 3), ('segment', 'description', 'Definition', false, 4),
  ('product_group', 'code', 'Code', true, 1), ('product_group', 'kind', 'Kind', true, 2), ('product_group', 'name', 'Name', false, 3), ('product_group', 'description', 'Definition', false, 4),
  ('profit_centre', 'code', 'Code', true, 1), ('profit_centre', 'plant_id', 'Plant', true, 2), ('profit_centre', 'segment_id', 'Segment', true, 3),
  ('profit_centre', 'product_segment_id', 'Product group', true, 4), ('profit_centre', 'valid_from', 'Valid from', true, 5),
  ('profit_centre', 'valid_to', 'Valid to', true, 6), ('profit_centre', 'renew', 'Renewal', true, 7),
  ('profit_centre', 'is_primary', 'Primary for the plant', false, 8), ('profit_centre', 'name', 'Name', false, 9), ('profit_centre', 'description', 'Definition', false, 10),
  ('department', 'letter', 'Letter', true, 1), ('department', 'name', 'Name', false, 2), ('department', 'description', 'Definition', false, 3),
  ('department', 'sort_order', 'Order', false, 4),
  ('catalogue_entry', 'letter', 'Department', true, 1), ('catalogue_entry', 'num', 'Number', true, 2),
  ('catalogue_entry', 'unit_segments', 'Segments it applies to', true, 3), ('catalogue_entry', 'plant_functions', 'Plant functions it applies to', true, 4),
  ('catalogue_entry', 'name', 'Name', false, 5), ('catalogue_entry', 'description', 'Definition', false, 6),
  ('cost_centre', 'code', 'Code', true, 1), ('cost_centre', 'pc_id', 'Profit centre', true, 2), ('cost_centre', 'le_id', 'Legal entity', true, 3),
  ('cost_centre', 'dept_letter', 'Department', true, 4), ('cost_centre', 'template_num', 'Catalogue entry', true, 5),
  ('cost_centre', 'valid_from', 'Valid from', true, 6), ('cost_centre', 'valid_to', 'Valid to', true, 7), ('cost_centre', 'renew', 'Renewal', true, 8),
  ('cost_centre', 'name', 'Name (from the catalogue)', false, 9), ('cost_centre', 'description', 'Definition (from the catalogue)', false, 10),
  ('material_type', 'code', 'Code', true, 1), ('material_type', 'range_from', 'Number range from', true, 2), ('material_type', 'range_to', 'Number range to', true, 3),
  ('material_type', 'price_control', 'Price control', true, 4), ('material_type', 'valuation_class', 'Valuation class', true, 5),
  ('material_type', 'valuated', 'Valuated', true, 6), ('material_type', 'can_buy', 'Can be bought', true, 7), ('material_type', 'can_make', 'Can be made', true, 8),
  ('material_type', 'can_sell', 'Can be sold', true, 9), ('material_type', 'name', 'Name', false, 10),
  ('material', 'code', 'Code', true, 1), ('material', 'material_type', 'Material type', true, 2), ('material', 'mg_id', 'Material group', true, 3),
  ('material', 'base_uom', 'Base unit', true, 4), ('material', 'hsn_code', 'HSN code', true, 5), ('material', 'batch_managed', 'Batch managed', true, 6),
  ('material', 'description', 'Description', false, 7), ('material', 'net_weight', 'Net weight', false, 8), ('material', 'gross_weight', 'Gross weight', false, 9),
  ('material', 'weight_uom', 'Weight unit', false, 10), ('material', 'shelf_life_days', 'Shelf life', false, 11)
) v (t, f, l, s, ord);

/* ------------------------------------------------------------ change requests carry edits and status changes */
ALTER TABLE md_change_request DROP CONSTRAINT md_change_request_action_check;
ALTER TABLE md_change_request ADD CONSTRAINT md_change_request_action_check CHECK (action IN ('edit', 'deactivate', 'activate', 'delete'));
ALTER TABLE md_change_request ADD COLUMN payload jsonb;        -- { field: { old, new } }; "address:<field>" for an address's contents
ALTER TABLE md_change_request ADD COLUMN resubmitted_at timestamptz;

-- the request lists sensitive fields by label
CREATE FUNCTION md_payload_labels(p_type text, p jsonb) RETURNS text LANGUAGE sql STABLE SET search_path = erp, public AS $$
  SELECT string_agg(coalesce(f.label, k.key), ', ' ORDER BY f.sort_order NULLS LAST)
    FROM jsonb_object_keys(p) k(key) LEFT JOIN md_field_class f ON f.record_type = p_type AND f.field = regexp_replace(k.key, '^address:', '')
$$;
GRANT EXECUTE ON FUNCTION md_payload_labels(text, jsonb) TO erp_app;

-- raise or amend the pending request for changes that need a second person (called from the save triggers)
CREATE FUNCTION md_intercept(p_type text, p_code text, p_action text, p_changes jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = erp, public AS $$
DECLARE pol md_action_policy; r md_change_request; v_reason text; v_payload jsonb; v_what text;
BEGIN
  v_what := md_payload_labels(p_type, p_changes);
  pol := md_policy(p_type, p_action);
  IF NOT user_can_any_le(current_app_user(), pol.perm) THEN
    RAISE EXCEPTION 'ERP-MDM-003: % of this % need approval; raising the request needs %, held by the ERP MDM Manager',
      CASE p_action WHEN 'edit' THEN 'changes to ' || v_what ELSE initcap(p_action) END, replace(p_type, '_', ' '), pol.perm;
  END IF;
  v_reason := nullif(trim(coalesce(current_setting('erp.change_reason', true), '')), '');
  SELECT * INTO r FROM md_change_request
   WHERE tenant_id = current_tenant() AND record_type = p_type AND record_code = p_code AND action = p_action AND status = 'pending' FOR UPDATE;
  IF FOUND THEN
    IF r.requested_by <> current_app_user() THEN
      RAISE EXCEPTION 'ERP-MDM-022: request % by another person is waiting for % of %; it must be decided first', r.request_no, p_action, p_code;
    END IF;
    -- the maker amends their own request: keep the original old values, take the new ones; drop fields set back
    SELECT jsonb_object_agg(k, v) INTO v_payload FROM (
      SELECT k, jsonb_build_object('old', coalesce(r.payload->k->'old', p_changes->k->'old'), 'new', coalesce(p_changes->k->'new', r.payload->k->'new')) v
        FROM (SELECT jsonb_object_keys(coalesce(r.payload, '{}') || p_changes) k) ks) x
     WHERE x.v->'old' IS DISTINCT FROM x.v->'new';
    IF v_payload IS NULL THEN
      UPDATE md_change_request SET status = 'cancelled', decided_at = now(), decision_note = 'All changes set back by the requester' WHERE request_id = r.request_id;
    ELSE
      UPDATE md_change_request SET payload = v_payload, resubmitted_at = now(),
             reason = coalesce(CASE WHEN length(v_reason) >= 5 THEN v_reason END, reason)
       WHERE request_id = r.request_id RETURNING * INTO r;
    END IF;
  ELSE
    IF v_reason IS NULL OR length(v_reason) < 5 THEN
      RAISE EXCEPTION 'ERP-MDM-021: % of % need approval: give a reason for the change (at least 5 characters)',
        CASE p_action WHEN 'edit' THEN 'changes to ' || v_what ELSE initcap(p_action) END, p_code;
    END IF;
    INSERT INTO md_change_request (tenant_id, request_no, record_type, record_code, action, reason, payload, requested_by)
    VALUES (current_tenant(), coalesce((SELECT max(request_no) FROM md_change_request WHERE tenant_id = current_tenant()), 0) + 1,
            p_type, p_code, p_action, v_reason, p_changes, current_app_user())
    RETURNING * INTO r;
  END IF;
  PERFORM set_config('erp.md_requested',
    coalesce(nullif(current_setting('erp.md_requested', true), '') || ',', '') || r.request_no || ':' || p_action || ':' || coalesce(v_what, ''), true);
END $$;

-- BEFORE UPDATE on each master table. Applies to the application login only; approved requests run as erp_system,
-- and updates made by other triggers (cascades) are part of an action already authorised.
CREATE FUNCTION trg_md_intercept() RETURNS trigger LANGUAGE plpgsql SET search_path = erp, public AS $$
DECLARE o jsonb := to_jsonb(OLD); n jsonb := to_jsonb(NEW); v_type text; v_code text; pol md_action_policy;
        v_col text; v_act text; ch jsonb;
BEGIN
  IF current_user <> 'erp_app' OR pg_trigger_depth() > 1 THEN RETURN NEW; END IF;
  v_type := md_type_of(TG_TABLE_NAME, o);
  v_code := md_code_of(v_type, o);
  -- status: active (true = in use) or blocked (true = not in use)
  v_col := CASE WHEN o ? 'active' THEN 'active' WHEN o ? 'blocked' THEN 'blocked' END;
  IF v_col IS NOT NULL AND o->v_col IS DISTINCT FROM n->v_col THEN
    v_act := CASE WHEN (n->>v_col)::boolean = (v_col = 'active') THEN 'activate' ELSE 'deactivate' END;
    pol := md_policy(v_type, v_act);
    IF pol.record_type IS NOT NULL AND NOT pol.allowed THEN RAISE EXCEPTION 'ERP-MDM-001: % of % is not allowed', v_act, v_type; END IF;
    IF pol.authority = 'second_person' THEN
      PERFORM md_intercept(v_type, v_code, v_act, jsonb_build_object(v_col, jsonb_build_object('old', o->v_col, 'new', n->v_col)));
      n := jsonb_set(n, ARRAY[v_col], o->v_col);
    END IF;
  END IF;
  SELECT jsonb_object_agg(f.field, jsonb_build_object('old', o->f.field, 'new', n->f.field)) INTO ch
    FROM md_field_class f WHERE f.record_type = v_type AND f.sensitive AND (o->f.field) IS DISTINCT FROM (n->f.field);
  IF ch IS NOT NULL THEN
    pol := md_policy(v_type, 'edit');
    IF pol.record_type IS NOT NULL AND NOT pol.allowed THEN
      RAISE EXCEPTION 'ERP-MDM-001: changing % of % is not allowed', md_payload_labels(v_type, ch), v_code;
    END IF;
    IF pol.authority = 'second_person' THEN
      PERFORM md_intercept(v_type, v_code, 'edit', ch);
      SELECT n || jsonb_object_agg(k, o->k) INTO n FROM jsonb_object_keys(ch) k;     -- the approved values stay live
    END IF;
  END IF;
  NEW := jsonb_populate_record(NEW, n);
  RETURN NEW;
END $$;

-- an address belongs to a record (registered / corporate address, GSTIN, plant): its contents follow that record's field
CREATE FUNCTION trg_md_intercept_address() RETURNS trigger LANGUAGE plpgsql SET search_path = erp, public AS $$
DECLARE own record; pol md_action_policy;
BEGIN
  IF current_user <> 'erp_app' OR pg_trigger_depth() > 1 THEN RETURN NEW; END IF;
  IF (to_jsonb(OLD) - 'address_id') = (to_jsonb(NEW) - 'address_id') THEN RETURN NEW; END IF;
  FOR own IN
    SELECT 'legal_entity' t, code, 'reg_address_id' f FROM legal_entity WHERE reg_address_id = OLD.address_id
    UNION ALL SELECT 'legal_entity', code, 'corp_address_id' FROM legal_entity WHERE corp_address_id = OLD.address_id
    UNION ALL SELECT 'business_place', code, 'address_id' FROM business_place WHERE address_id = OLD.address_id
    UNION ALL SELECT 'plant', code, 'address_id' FROM plant WHERE address_id = OLD.address_id
  LOOP
    CONTINUE WHEN NOT EXISTS (SELECT 1 FROM md_field_class WHERE record_type = own.t AND field = own.f AND sensitive);
    pol := md_policy(own.t, 'edit');
    IF pol.authority = 'second_person' AND pol.allowed THEN
      PERFORM md_intercept(own.t, own.code, 'edit', jsonb_build_object('address:' || own.f,
        jsonb_build_object('old', to_jsonb(OLD) - 'tenant_id', 'new', to_jsonb(NEW) - 'tenant_id')));
      RETURN OLD;
    END IF;
  END LOOP;
  RETURN NEW;
END $$;

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['legal_entity', 'business_place', 'plant', 'segment', 'profit_centre', 'cost_centre', 'cc_department', 'cc_template', 'material_type', 'material'] LOOP
    EXECUTE format('CREATE TRIGGER aaa_md_intercept BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION trg_md_intercept()', t);
  END LOOP;
END $$;
CREATE TRIGGER aaa_md_intercept BEFORE UPDATE ON address FOR EACH ROW EXECUTE FUNCTION trg_md_intercept_address();

/* ------------------------------------------------------------ carrying out an approved change */
CREATE FUNCTION md_execute_change(p_type text, p_code text, p_payload jsonb) RETURNS void LANGUAGE plpgsql SET search_path = erp, public AS $$
DECLARE v_table text := md_table(p_type); v_where text := md_where(p_type); k text; v jsonb; cur jsonb; cols text[] := '{}'; plain jsonb := '{}';
        acols text;
BEGIN
  EXECUTE format('SELECT to_jsonb(t) FROM %I t WHERE %s', v_table, v_where) INTO cur USING p_code;
  IF cur IS NULL THEN RAISE EXCEPTION 'ERP-ORG-031: % % not found', p_type, p_code; END IF;
  FOR k, v IN SELECT * FROM jsonb_each(p_payload) LOOP
    IF k LIKE 'address:%' THEN
      SELECT string_agg(quote_ident(c), ', ') INTO acols FROM jsonb_object_keys(v->'new') c WHERE c NOT IN ('address_id', 'tenant_id');
      EXECUTE format('UPDATE address SET (%s) = (SELECT %s FROM jsonb_populate_record(NULL::address, $1)) WHERE address_id = $2', acols, acols)
        USING v->'new', (cur->>substr(k, 9))::uuid;
    ELSE
      IF (cur->k) IS DISTINCT FROM (v->'old') THEN
        RAISE EXCEPTION 'ERP-MDM-023: % of % has changed since the request was raised; reject it and raise it again', k, p_code;
      END IF;
      cols := cols || quote_ident(k); plain := plain || jsonb_build_object(k, v->'new');
    END IF;
  END LOOP;
  IF array_length(cols, 1) > 0 THEN
    EXECUTE format('UPDATE %I SET (%s) = (SELECT %s FROM jsonb_populate_record(NULL::%I, $2)) WHERE %s',
                   v_table, array_to_string(cols, ', '), array_to_string(cols, ', '), v_table, v_where) USING p_code, plain;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION decide_md_change(p_request uuid, p_approve boolean, p_note text) RETURNS md_change_request
LANGUAGE plpgsql SECURITY DEFINER SET search_path = erp, public AS $$
DECLARE r md_change_request; pol md_action_policy;
BEGIN
  SELECT * INTO r FROM md_change_request WHERE request_id = p_request FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'ERP-MDM-005: request not found'; END IF;
  IF r.status <> 'pending' THEN RAISE EXCEPTION 'ERP-MDM-006: request % is already %', r.request_no, r.status; END IF;
  IF r.requested_by = current_app_user() THEN RAISE EXCEPTION 'ERP-MDM-008: you raised this request; another person must decide it'; END IF;
  pol := md_policy(r.record_type, r.action);
  IF NOT user_can_any_le(current_app_user(), coalesce(pol.approve_perm, 'master.approve')) THEN
    RAISE EXCEPTION 'ERP-MDM-007: deciding needs %, held by the ERP Controller', coalesce(pol.approve_perm, 'master.approve');
  END IF;
  IF NOT p_approve THEN
    IF coalesce(trim(p_note), '') = '' THEN RAISE EXCEPTION 'ERP-MDM-009: give a reason for rejecting'; END IF;
    UPDATE md_change_request SET status = 'rejected', decided_by = current_app_user(), decided_at = now(), decision_note = trim(p_note)
     WHERE request_id = p_request RETURNING * INTO r;
    RETURN r;
  END IF;
  PERFORM set_config('erp.audit_reason', format('Request %s: %s', r.request_no, r.reason), true);
  BEGIN
    IF r.action = 'delete' THEN PERFORM md_execute_delete(r.record_type, r.record_code);
    ELSE PERFORM md_execute_change(r.record_type, r.record_code, r.payload);
    END IF;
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

-- deletion is still raised from the Delete button; edits and status changes are raised by saving the record
CREATE OR REPLACE FUNCTION request_md_change(p_type text, p_code text, p_action text, p_reason text) RETURNS md_change_request
LANGUAGE plpgsql SECURITY DEFINER SET search_path = erp, public AS $$
DECLARE pol md_action_policy; r md_change_request; v_block text;
BEGIN
  IF p_action <> 'delete' THEN RAISE EXCEPTION 'ERP-MDM-024: % is requested by saving the record', p_action; END IF;
  pol := md_policy(p_type, p_action);
  IF pol.record_type IS NULL OR NOT pol.allowed THEN RAISE EXCEPTION 'ERP-MDM-001: % of % is not allowed', p_action, p_type; END IF;
  IF pol.authority <> 'second_person' THEN RAISE EXCEPTION 'ERP-MDM-002: % of % needs no approval; do it directly', p_action, p_type; END IF;
  IF NOT user_can_any_le(current_app_user(), pol.perm) THEN
    RAISE EXCEPTION 'ERP-MDM-003: raising this request needs %, held by the ERP MDM Manager', pol.perm;
  END IF;
  v_block := org_blockers_text(p_type, p_code, 'delete');
  IF v_block IS NOT NULL THEN RAISE EXCEPTION 'ERP-ORG-030: roll back first: %', v_block; END IF;
  INSERT INTO md_change_request (tenant_id, request_no, record_type, record_code, action, reason, impact, requested_by)
  VALUES (current_tenant(), coalesce((SELECT max(request_no) FROM md_change_request WHERE tenant_id = current_tenant()), 0) + 1,
          p_type, p_code, p_action, trim(p_reason), (SELECT jsonb_agg(to_jsonb(i)) FROM org_impact(p_type, p_code, p_action) i), current_app_user())
  RETURNING * INTO r;
  RETURN r;
END $$;

-- 0019: the approval workflow now exists for edit, deactivate and activate as well
CREATE OR REPLACE FUNCTION followup_met(f md_followup, c md_policy_change) RETURNS boolean
LANGUAGE sql STABLE SET search_path = erp, public AS $$
  SELECT CASE f.kind
    WHEN 'requester' THEN EXISTS (SELECT 1 FROM holders('master.request', f.le_id))
    WHEN 'approver'  THEN EXISTS (SELECT 1 FROM holders('master.approve', f.le_id))
    WHEN 'operator'  THEN EXISTS (SELECT 1 FROM holders('master.manage', f.le_id))
    WHEN 'pending_requests' THEN NOT EXISTS (SELECT 1 FROM md_change_request r WHERE r.tenant_id = c.tenant_id AND r.record_type = c.record_type
                                               AND r.action = c.action AND r.status = 'pending')
    WHEN 'workflow' THEN c.action IN ('edit', 'deactivate', 'activate', 'delete')
                         AND (c.record_type <> 'material_type' OR c.action IN ('edit', 'delete'))
    ELSE f.cleared END
$$;

ALTER FUNCTION md_intercept(text, text, text, jsonb) OWNER TO erp_system;
ALTER FUNCTION md_execute_change(text, text, jsonb) OWNER TO erp_system;
ALTER FUNCTION decide_md_change(uuid, boolean, text) OWNER TO erp_system;
ALTER FUNCTION request_md_change(text, text, text, text) OWNER TO erp_system;
REVOKE ALL ON FUNCTION md_intercept(text, text, text, jsonb), md_execute_change(text, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION md_intercept(text, text, text, jsonb) TO erp_app;      -- runs from the save triggers
GRANT UPDATE ON legal_entity, business_place, plant, segment, profit_centre, cost_centre, cc_department, cc_template, material_type, material, address TO erp_system;
GRANT SELECT ON material_type, material TO erp_system;

/* ------------------------------------------------------------ serial numbers: never reused */
CREATE TABLE md_serial (
  tenant_id   uuid NOT NULL REFERENCES tenant,
  record_type text NOT NULL REFERENCES md_record_type,
  last_serial bigint NOT NULL,
  PRIMARY KEY (tenant_id, record_type)
);
ALTER TABLE md_serial ENABLE ROW LEVEL SECURITY; ALTER TABLE md_serial FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON md_serial USING (tenant_id = current_tenant()) WITH CHECK (tenant_id = current_tenant());
GRANT SELECT ON md_serial TO erp_app;
GRANT SELECT, INSERT, UPDATE ON md_serial TO erp_system;

CREATE FUNCTION trg_md_serial() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = erp, public AS $$
DECLARE v_type text; v_prev text := current_setting('app.tenant_id', true);
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.serial IS DISTINCT FROM OLD.serial THEN RAISE EXCEPTION 'ERP-MDM-030: a record''s serial number cannot change'; END IF;
    RETURN NEW;
  END IF;
  v_type := md_type_of(TG_TABLE_NAME, to_jsonb(NEW));
  PERFORM set_config('app.tenant_id', NEW.tenant_id::text, true);
  INSERT INTO md_serial (tenant_id, record_type, last_serial) VALUES (NEW.tenant_id, v_type, 1)
  ON CONFLICT (tenant_id, record_type) DO UPDATE SET last_serial = md_serial.last_serial + 1
  RETURNING last_serial INTO NEW.serial;
  PERFORM set_config('app.tenant_id', coalesce(v_prev, ''), true);
  RETURN NEW;
END $$;
ALTER FUNCTION trg_md_serial() OWNER TO erp_system;

SET session_replication_role = replica;      -- backfill without firing the record triggers
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['legal_entity', 'business_place', 'plant', 'segment', 'profit_centre', 'cost_centre', 'cc_department', 'cc_template', 'material_type', 'material'] LOOP
    EXECUTE format('ALTER TABLE %I ADD COLUMN serial bigint', t);
    EXECUTE format($q$UPDATE %1$I x SET serial = s.n FROM (
        SELECT ctid AS id, row_number() OVER (PARTITION BY tenant_id, md_type_of(%1$L, to_jsonb(y)) ORDER BY md_code_of(md_type_of(%1$L, to_jsonb(y)), to_jsonb(y))) n
          FROM %1$I y) s WHERE x.ctid = s.id$q$, t);
    EXECUTE format($q$INSERT INTO md_serial SELECT tenant_id, md_type_of(%1$L, to_jsonb(y)), max(serial) FROM %1$I y GROUP BY 1, 2$q$, t);
    EXECUTE format('ALTER TABLE %I ALTER COLUMN serial SET NOT NULL', t);
    EXECUTE format('CREATE TRIGGER aaa_md_serial BEFORE INSERT OR UPDATE OF serial ON %I FOR EACH ROW EXECUTE FUNCTION trg_md_serial()', t);
  END LOOP;
END $$;
SET session_replication_role = origin;
CREATE UNIQUE INDEX legal_entity_serial_uq ON legal_entity (tenant_id, serial);
CREATE UNIQUE INDEX business_place_serial_uq ON business_place (tenant_id, serial);
CREATE UNIQUE INDEX plant_serial_uq ON plant (tenant_id, serial);
CREATE UNIQUE INDEX segment_serial_uq ON segment (tenant_id, kind, serial);
CREATE UNIQUE INDEX profit_centre_serial_uq ON profit_centre (tenant_id, serial);
CREATE UNIQUE INDEX cost_centre_serial_uq ON cost_centre (tenant_id, serial);
CREATE UNIQUE INDEX cc_department_serial_uq ON cc_department (tenant_id, serial);
CREATE UNIQUE INDEX cc_template_serial_uq ON cc_template (tenant_id, serial);
CREATE UNIQUE INDEX material_type_serial_uq ON material_type (tenant_id, serial);
CREATE UNIQUE INDEX material_serial_uq ON material (tenant_id, serial);

-- the gap report: every serial that no longer exists, with its deletion from the history
CREATE VIEW v_md_serial_gaps WITH (security_invoker = true) AS
WITH present AS (
  SELECT 'legal_entity' rt, serial FROM legal_entity UNION ALL SELECT 'business_place', serial FROM business_place
  UNION ALL SELECT 'plant', serial FROM plant UNION ALL SELECT CASE kind WHEN 'unit' THEN 'segment' ELSE 'product_group' END, serial FROM segment
  UNION ALL SELECT 'profit_centre', serial FROM profit_centre UNION ALL SELECT 'cost_centre', serial FROM cost_centre
  UNION ALL SELECT 'department', serial FROM cc_department UNION ALL SELECT 'catalogue_entry', serial FROM cc_template
  UNION ALL SELECT 'material_type', serial FROM material_type UNION ALL SELECT 'material', serial FROM material),
missing AS (
  SELECT s.record_type, g.n FROM md_serial s, generate_series(1, s.last_serial) g(n)
   WHERE NOT EXISTS (SELECT 1 FROM present p WHERE p.rt = s.record_type AND p.serial = g.n))
SELECT m.record_type, t.name AS record_type_name, m.n AS serial, d.code, d.deleted_at, d.deleted_by, d.reason,
       (regexp_match(d.reason, '^Request (\d+):'))[1]::bigint AS request_no
  FROM missing m JOIN md_record_type t ON t.code = m.record_type
  LEFT JOIN LATERAL (
    SELECT md_code_of(m.record_type, e.before_val) AS code, e.occurred_at AS deleted_at, coalesce(u.display_name, e.user_id::text) AS deleted_by, e.reason
      FROM audit_event e LEFT JOIN app_user u ON u.user_id = e.user_id
     WHERE e.table_name = md_table(m.record_type) AND lower(e.action) = 'delete' AND (e.before_val->>'serial')::bigint = m.n
       AND md_type_of(e.table_name, e.before_val) = m.record_type
     ORDER BY e.seq DESC LIMIT 1) d ON true;
GRANT SELECT ON v_md_serial_gaps TO erp_app;
