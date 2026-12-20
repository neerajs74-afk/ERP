-- 0017  Standing rule: nothing is deleted or switched off while child entries still depend on it
--   * delete: refused while business children exist; they must be rolled back (removed) first. Rows that are
--     part of the record itself, or that the system set up with it, are removed with it and listed beforehand.
--   * deactivate: deactivating a legal entity, GSTIN, plant or profit centre also deactivates its active
--     children below it (the screen lists them and asks first). A segment or product group with active
--     profit centres cannot be deactivated. Reactivating never reactivates children.
--   * key edits: a key that child codes or postings carry cannot change while they exist:
--       legal entity short code (plant codes) ERP-ORG-048, legal entity PAN (GSTINs) ERP-ORG-049,
--       profit centre segment / product group / plant once postings exist ERP-ORG-050
--   * org_impact(object, code, action) answers "what does this delete / deactivation touch?" for the screen
--   * no silent cascades: a plant named on a plant-specific catalogue entry can no longer vanish from it
SET search_path = erp, public;

ALTER TABLE cc_template_plant DROP CONSTRAINT cc_template_plant_tenant_id_plant_id_fkey,
  ADD CONSTRAINT cc_template_plant_plant_fk FOREIGN KEY (tenant_id, plant_id) REFERENCES plant (tenant_id, plant_id);

-- ------------------------------------------------------------------ impact of a delete or a deactivation
-- effect: 'blocks' = must be rolled back first; 'with' = removed / deactivated together with the record
CREATE FUNCTION org_impact(p_object text, p_code text, p_action text)
RETURNS TABLE (kind text, n integer, codes text, effect text)
LANGUAGE plpgsql STABLE SET search_path = erp, public AS $$
#variable_conflict use_column
DECLARE v_id uuid; v_letter char(1); v_num char(2);
BEGIN
  IF p_action NOT IN ('delete', 'deactivate') THEN RAISE EXCEPTION 'ERP-ORG-051: action is delete or deactivate'; END IF;

  IF p_object = 'legal_entity' THEN
    SELECT le_id INTO v_id FROM legal_entity WHERE code = p_code;
    IF p_action = 'delete' THEN
      RETURN QUERY SELECT * FROM (
      SELECT 'GSTINs', count(*)::int, string_agg(code, ', ' ORDER BY code), 'blocks' FROM business_place WHERE le_id = v_id
      UNION ALL SELECT 'plants', count(*)::int, string_agg(code, ', ' ORDER BY code), 'blocks' FROM plant WHERE le_id = v_id
      UNION ALL SELECT 'cost centres', count(*)::int, string_agg(code, ', ' ORDER BY code), 'blocks' FROM cost_centre WHERE le_id = v_id
      UNION ALL SELECT 'journals', count(*)::int, NULL, 'blocks' FROM journal_header WHERE le_id = v_id
      UNION ALL SELECT 'opening balances', count(*)::int, NULL, 'blocks' FROM legacy_tb WHERE le_id = v_id
      UNION ALL SELECT 'user roles', count(*)::int, NULL, 'blocks' FROM user_le_role WHERE le_id = v_id
      UNION ALL SELECT 'GL account extensions', count(*)::int, NULL, 'blocks' FROM gl_account_le WHERE le_id = v_id
      UNION ALL SELECT 'business partner extensions', count(*)::int, NULL, 'blocks' FROM bp_le_role WHERE le_id = v_id
      UNION ALL SELECT 'fiscal periods', count(*)::int, NULL, 'with' FROM fiscal_period WHERE le_id = v_id
      UNION ALL SELECT 'posting period settings', count(*)::int, NULL, 'with' FROM period_status WHERE le_id = v_id
      UNION ALL SELECT 'departments given by the group', count(*)::int, string_agg(letter::text, '' ORDER BY letter), 'with' FROM le_department WHERE le_id = v_id
      ) x (kind, n, codes, effect) WHERE x.n > 0;
    ELSE
      RETURN QUERY SELECT * FROM (
      SELECT 'GSTINs', count(*)::int, string_agg(code, ', ' ORDER BY code), 'with' FROM business_place WHERE le_id = v_id AND active
      UNION ALL SELECT 'plants', count(*)::int, string_agg(code, ', ' ORDER BY code), 'with' FROM plant WHERE le_id = v_id AND active
      UNION ALL SELECT 'profit centres', count(*)::int, string_agg(pc.code, ', ' ORDER BY pc.code), 'with'
                  FROM profit_centre pc JOIN plant p USING (plant_id) WHERE p.le_id = v_id AND NOT pc.blocked
      UNION ALL SELECT 'cost centres', count(*)::int, string_agg(code, ', ' ORDER BY code), 'with' FROM cost_centre WHERE le_id = v_id AND NOT blocked
      ) x (kind, n, codes, effect) WHERE x.n > 0;
    END IF;

  ELSIF p_object = 'business_place' THEN
    SELECT bplace_id INTO v_id FROM business_place WHERE code = p_code;
    IF p_action = 'delete' THEN
      RETURN QUERY SELECT * FROM (
      SELECT 'plants', count(*)::int, string_agg(code, ', ' ORDER BY code), 'blocks' FROM plant WHERE bplace_id = v_id
      UNION ALL SELECT 'journal lines', count(*)::int, NULL, 'blocks' FROM journal_line WHERE bplace_id = v_id
      ) x (kind, n, codes, effect) WHERE x.n > 0;
    ELSE
      RETURN QUERY SELECT * FROM (
      SELECT 'plants', count(*)::int, string_agg(code, ', ' ORDER BY code), 'with' FROM plant WHERE bplace_id = v_id AND active
      UNION ALL SELECT 'profit centres', count(*)::int, string_agg(pc.code, ', ' ORDER BY pc.code), 'with'
                  FROM profit_centre pc JOIN plant p USING (plant_id) WHERE p.bplace_id = v_id AND NOT pc.blocked
      UNION ALL SELECT 'cost centres', count(*)::int, string_agg(c.code, ', ' ORDER BY c.code), 'with'
                  FROM cost_centre c JOIN profit_centre pc USING (pc_id) JOIN plant p ON p.plant_id = pc.plant_id WHERE p.bplace_id = v_id AND NOT c.blocked
      ) x (kind, n, codes, effect) WHERE x.n > 0;
    END IF;

  ELSIF p_object = 'plant' THEN
    SELECT plant_id INTO v_id FROM plant WHERE code = p_code;
    IF p_action = 'delete' THEN
      RETURN QUERY SELECT * FROM (
      SELECT 'profit centres', count(*)::int, string_agg(code, ', ' ORDER BY code), 'blocks' FROM profit_centre WHERE plant_id = v_id
      UNION ALL SELECT 'material plant extensions', count(*)::int, NULL, 'blocks' FROM material_plant WHERE plant_id = v_id
      UNION ALL SELECT 'plant-specific catalogue entries', count(*)::int, string_agg(letter || num, ', ' ORDER BY letter, num), 'blocks' FROM cc_template_plant WHERE plant_id = v_id
      UNION ALL SELECT 'department ticks', count(*)::int, string_agg(letter::text, '' ORDER BY letter), 'with' FROM plant_department WHERE plant_id = v_id
      ) x (kind, n, codes, effect) WHERE x.n > 0;
    ELSE
      RETURN QUERY SELECT * FROM (
      SELECT 'profit centres', count(*)::int, string_agg(code, ', ' ORDER BY code), 'with' FROM profit_centre WHERE plant_id = v_id AND NOT blocked
      UNION ALL SELECT 'cost centres', count(*)::int, string_agg(c.code, ', ' ORDER BY c.code), 'with'
                  FROM cost_centre c JOIN profit_centre pc USING (pc_id) WHERE pc.plant_id = v_id AND NOT c.blocked
      ) x (kind, n, codes, effect) WHERE x.n > 0;
    END IF;

  ELSIF p_object = 'profit_centre' THEN
    SELECT pc_id INTO v_id FROM profit_centre WHERE code = p_code;
    IF p_action = 'delete' THEN
      RETURN QUERY SELECT * FROM (
      SELECT 'cost centres', count(*)::int, string_agg(code, ', ' ORDER BY code), 'blocks' FROM cost_centre WHERE pc_id = v_id
      UNION ALL SELECT 'journal lines', count(*)::int, NULL, 'blocks' FROM journal_line WHERE pc_id = v_id
      UNION ALL SELECT 'legal entity assignment', count(*)::int, NULL, 'with' FROM profit_centre_le WHERE pc_id = v_id
      ) x (kind, n, codes, effect) WHERE x.n > 0;
    ELSE
      RETURN QUERY SELECT * FROM (
      SELECT 'cost centres', count(*)::int, string_agg(code, ', ' ORDER BY code), 'with' FROM cost_centre WHERE pc_id = v_id AND NOT blocked
      ) x (kind, n, codes, effect) WHERE x.n > 0;
    END IF;

  ELSIF p_object = 'cost_centre' THEN
    SELECT cc_id INTO v_id FROM cost_centre WHERE code = p_code;
    IF p_action = 'delete' THEN
      RETURN QUERY SELECT * FROM (
SELECT 'journal lines', count(*)::int, NULL, 'blocks' FROM journal_line WHERE cc_id = v_id
      ) x (kind, n, codes, effect) WHERE x.n > 0;
    END IF;

  ELSIF p_object IN ('segment', 'product_group') THEN
    SELECT segment_id INTO v_id FROM segment WHERE code = p_code AND kind::text = CASE p_object WHEN 'segment' THEN 'unit' ELSE 'product' END;
    RETURN QUERY SELECT * FROM (
    SELECT 'profit centres', count(*)::int, string_agg(code, ', ' ORDER BY code), 'blocks' FROM profit_centre
     WHERE v_id IN (segment_id, product_segment_id) AND (p_action = 'delete' OR NOT blocked)
      ) x (kind, n, codes, effect) WHERE x.n > 0;

  ELSIF p_object = 'department' THEN
    IF p_action = 'delete' THEN
      RETURN QUERY SELECT * FROM (
      SELECT 'catalogue entries', count(*)::int, string_agg(letter || num, ', ' ORDER BY num), 'blocks' FROM cc_template WHERE letter = p_code
      UNION ALL SELECT 'cost centres', count(*)::int, string_agg(code, ', ' ORDER BY code), 'blocks' FROM cost_centre WHERE dept_letter = p_code
      UNION ALL SELECT 'plant ticks', count(*)::int, string_agg(p.code, ', ' ORDER BY p.code), 'blocks' FROM plant_department pd JOIN plant p USING (plant_id) WHERE pd.letter = p_code
      UNION ALL SELECT 'legal entities given it', count(*)::int, string_agg(e.code, ', ' ORDER BY e.code), 'with' FROM le_department ld JOIN legal_entity e USING (le_id) WHERE ld.letter = p_code
      ) x (kind, n, codes, effect) WHERE x.n > 0;
    END IF;

  ELSIF p_object = 'catalogue_entry' THEN
    v_letter := left(p_code, 1); v_num := right(p_code, 2);
    IF p_action = 'delete' THEN
      RETURN QUERY SELECT * FROM (
      SELECT 'cost centres (allocations)', count(*)::int, string_agg(code, ', ' ORDER BY code), 'blocks' FROM cost_centre WHERE dept_letter = v_letter AND template_num = v_num
      UNION ALL SELECT 'plants it is limited to', count(*)::int, string_agg(p.code, ', ' ORDER BY p.code), 'with'
                  FROM cc_template_plant x JOIN plant p USING (plant_id) WHERE x.letter = v_letter AND x.num = v_num
      ) x (kind, n, codes, effect) WHERE x.n > 0;
    END IF;
  ELSE
    RAISE EXCEPTION 'ERP-ORG-051: unknown object %', p_object;
  END IF;
END $$;
GRANT EXECUTE ON FUNCTION org_impact(text, text, text) TO erp_app;

CREATE FUNCTION org_blockers_text(p_object text, p_code text, p_action text) RETURNS text
LANGUAGE sql STABLE SET search_path = erp, public AS $$
  SELECT string_agg(n || ' ' || kind || coalesce(' (' || codes || ')', ''), '; ')
    FROM org_impact(p_object, p_code, p_action) WHERE effect = 'blocks'
$$;
GRANT EXECUTE ON FUNCTION org_blockers_text(text, text, text) TO erp_app;

-- the legal entity delete now refuses every business child and removes only its own set-up
CREATE OR REPLACE FUNCTION delete_legal_entity(p_le uuid) RETURNS void LANGUAGE plpgsql
  SET search_path = erp, public AS $$
DECLARE v_code text; v_what text;
BEGIN
  IF NOT user_can_any_le(current_app_user(), 'master.manage') THEN RAISE EXCEPTION 'ERP-ORG-026: master.manage needed'; END IF;
  SELECT code INTO v_code FROM legal_entity WHERE le_id = p_le;
  v_what := org_blockers_text('legal_entity', v_code, 'delete');
  IF v_what IS NOT NULL THEN
    RAISE EXCEPTION 'ERP-ORG-027: roll back first: %; or deactivate the legal entity instead', v_what;
  END IF;
  DELETE FROM period_status WHERE le_id = p_le;
  DELETE FROM fiscal_period WHERE le_id = p_le;
  DELETE FROM profit_centre_le WHERE le_id = p_le;
  DELETE FROM legal_entity WHERE le_id = p_le;      -- department grants go with it (part of the entity's set-up)
END $$;

-- ------------------------------------------------------------------ deactivation flows down
CREATE FUNCTION trg_deactivate_children() RETURNS trigger LANGUAGE plpgsql SET search_path = erp, public AS $$
BEGIN
  IF TG_TABLE_NAME = 'profit_centre' THEN
    IF NOT OLD.blocked AND NEW.blocked THEN
      UPDATE cost_centre SET blocked = true WHERE pc_id = NEW.pc_id AND NOT blocked;
    END IF;
    RETURN NULL;
  END IF;
  IF NOT (OLD.active AND NOT NEW.active) THEN RETURN NULL; END IF;
  IF TG_TABLE_NAME = 'legal_entity' THEN
    UPDATE business_place SET active = false WHERE le_id = NEW.le_id AND active;
    UPDATE plant SET active = false WHERE le_id = NEW.le_id AND active;          -- any plant not reached through a GSTIN
  ELSIF TG_TABLE_NAME = 'business_place' THEN
    UPDATE plant SET active = false WHERE bplace_id = NEW.bplace_id AND active;
  ELSIF TG_TABLE_NAME = 'plant' THEN
    UPDATE profit_centre SET blocked = true WHERE plant_id = NEW.plant_id AND NOT blocked;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER deactivate_children AFTER UPDATE OF active ON legal_entity   FOR EACH ROW EXECUTE FUNCTION trg_deactivate_children();
CREATE TRIGGER deactivate_children AFTER UPDATE OF active ON business_place FOR EACH ROW EXECUTE FUNCTION trg_deactivate_children();
CREATE TRIGGER deactivate_children AFTER UPDATE OF active ON plant          FOR EACH ROW EXECUTE FUNCTION trg_deactivate_children();
CREATE TRIGGER deactivate_children AFTER UPDATE OF blocked ON profit_centre FOR EACH ROW EXECUTE FUNCTION trg_deactivate_children();

-- a segment or product group in use by active profit centres stays active
CREATE FUNCTION trg_segment_in_use() RETURNS trigger LANGUAGE plpgsql SET search_path = erp, public AS $$
DECLARE v text;
BEGIN
  IF OLD.active AND NOT NEW.active THEN
    SELECT string_agg(code, ', ' ORDER BY code) INTO v FROM profit_centre WHERE NEW.segment_id IN (segment_id, product_segment_id) AND NOT blocked;
    IF v IS NOT NULL THEN
      RAISE EXCEPTION 'ERP-ORG-047: % is used by active profit centres %; deactivate or change those first',
        CASE NEW.kind WHEN 'unit' THEN 'segment ' ELSE 'product group ' END || NEW.code, v;
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER segment_in_use BEFORE UPDATE OF active ON segment FOR EACH ROW EXECUTE FUNCTION trg_segment_in_use();

-- ------------------------------------------------------------------ key edits
CREATE FUNCTION trg_le_keys() RETURNS trigger LANGUAGE plpgsql SET search_path = erp, public AS $$
BEGIN
  IF NEW.short_code IS DISTINCT FROM OLD.short_code AND EXISTS (SELECT 1 FROM plant WHERE le_id = NEW.le_id) THEN
    RAISE EXCEPTION 'ERP-ORG-048: plant codes carry the short code %; it cannot change while the entity has plants', OLD.short_code;
  END IF;
  IF NEW.pan IS DISTINCT FROM OLD.pan AND EXISTS (SELECT 1 FROM business_place WHERE le_id = NEW.le_id) THEN
    RAISE EXCEPTION 'ERP-ORG-049: the entity''s GSTINs contain PAN %; it cannot change while GSTINs exist', OLD.pan;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER le_keys BEFORE UPDATE OF short_code, pan ON legal_entity FOR EACH ROW EXECUTE FUNCTION trg_le_keys();

CREATE FUNCTION trg_pc_keys() RETURNS trigger LANGUAGE plpgsql SET search_path = erp, public AS $$
BEGIN
  IF (NEW.segment_id, NEW.product_segment_id, NEW.plant_id) IS DISTINCT FROM (OLD.segment_id, OLD.product_segment_id, OLD.plant_id)
     AND EXISTS (SELECT 1 FROM journal_line WHERE pc_id = NEW.pc_id) THEN
    RAISE EXCEPTION 'ERP-ORG-050: profit centre % has postings; its plant, segment and product group are fixed (add a new profit centre instead)', OLD.code;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pc_keys BEFORE UPDATE OF segment_id, product_segment_id, plant_id ON profit_centre FOR EACH ROW EXECUTE FUNCTION trg_pc_keys();
