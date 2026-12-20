-- 0010  Cost centre definitions and suggestions by plant function
--   * a cost centre code reads nn cc s p d xx: plant number, LE short code, segment, product group, department, number;
--     the department letter + number (the catalogue template) carries a written definition
--   * catalogue templates name the plant functions they suit (COF, PKG, HOF ...); NULL = every function
--   * suggestions: the templates that fit a plant (its function and its profit centre's segment), with what exists
--   * each plant states the departments it has; suggestions come only from those departments
--   * the generator can create a chosen subset of the suggestions
SET search_path = erp, public;

CREATE TABLE plant_department (
  tenant_id uuid NOT NULL,
  plant_id  uuid NOT NULL,
  letter    char(1) NOT NULL,
  PRIMARY KEY (tenant_id, plant_id, letter),
  FOREIGN KEY (tenant_id, plant_id) REFERENCES plant (tenant_id, plant_id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, letter) REFERENCES cc_department (tenant_id, letter)
);
ALTER TABLE plant_department ENABLE ROW LEVEL SECURITY;
ALTER TABLE plant_department FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON plant_department USING (tenant_id = current_tenant()) WITH CHECK (tenant_id = current_tenant());
GRANT SELECT, INSERT, DELETE ON plant_department TO erp_app;
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON plant_department FOR EACH ROW EXECUTE FUNCTION trg_audit('letter');

ALTER TABLE cc_template
  ADD COLUMN description     text CHECK (length(description) <= 400),
  ADD COLUMN plant_functions text[] CHECK (plant_functions <@ ARRAY['ROF','COF','PPL','PKG','CNF','TRD','ISD','HOF']::text[]);
ALTER TABLE cost_centre ADD COLUMN description text CHECK (length(description) <= 400);

-- templates that fit a profit centre: its plant's function, its segment, and a department the plant has
CREATE FUNCTION cc_suggestions(p_pc uuid)
RETURNS TABLE (letter char(1), num char(2), code text, name text, description text, department text, already boolean)
LANGUAGE sql STABLE SET search_path = erp, public AS $$
  SELECT t.letter, t.num, pc.code || t.letter || t.num, t.name, t.description, d.name,
         EXISTS (SELECT 1 FROM cost_centre c WHERE c.tenant_id = pc.tenant_id AND c.code = pc.code || t.letter || t.num)
    FROM profit_centre pc
    JOIN plant pl ON pl.plant_id = pc.plant_id
    JOIN segment u ON u.segment_id = pc.segment_id
    JOIN cc_template t ON t.tenant_id = pc.tenant_id AND t.active
    JOIN cc_department d ON d.tenant_id = t.tenant_id AND d.letter = t.letter
   WHERE pc.pc_id = p_pc
     AND (t.unit_segments IS NULL OR u.code = ANY (t.unit_segments))
     AND (t.plant_functions IS NULL OR pl.function::text = ANY (t.plant_functions))
     AND EXISTS (SELECT 1 FROM plant_department pd WHERE pd.plant_id = pl.plant_id AND pd.letter = t.letter)
   ORDER BY t.letter, t.num
$$;

-- generator: all fitting templates, or only the chosen ones ('B01', 'A02' ...); copies name and definition
DROP FUNCTION generate_cost_centres(uuid);
CREATE FUNCTION generate_cost_centres(p_pc uuid, p_only text[] DEFAULT NULL) RETURNS integer LANGUAGE plpgsql
  SET search_path = erp, public AS $$
DECLARE pc profit_centre; v_le uuid; n integer;
BEGIN
  SELECT * INTO pc FROM profit_centre WHERE pc_id = p_pc;
  IF NOT FOUND THEN RAISE EXCEPTION 'ERP-ORG-013: profit centre not found'; END IF;
  SELECT min(le_id::text)::uuid INTO v_le FROM profit_centre_le WHERE pc_id = p_pc HAVING count(*) = 1;
  IF v_le IS NULL THEN
    RAISE EXCEPTION 'ERP-ORG-014: profit centre must be assigned to exactly one legal entity to generate cost centres';
  END IF;
  IF NOT user_can(current_app_user(), v_le, 'master.manage') THEN
    RAISE EXCEPTION 'ERP-ORG-015: master.manage needed';
  END IF;
  IF p_only IS NOT NULL AND EXISTS (SELECT 1 FROM unnest(p_only) x
       WHERE x NOT IN (SELECT s.letter || s.num FROM cc_suggestions(p_pc) s)) THEN
    RAISE EXCEPTION 'ERP-ORG-033: % is not a suggestion for profit centre %',
      (SELECT string_agg(x, ', ') FROM unnest(p_only) x WHERE x NOT IN (SELECT s.letter || s.num FROM cc_suggestions(p_pc) s)), pc.code;
  END IF;
  INSERT INTO cost_centre (tenant_id, le_id, pc_id, code, name, description, dept_letter, template_num)
  SELECT pc.tenant_id, v_le, p_pc, s.code, s.name, s.description, s.letter, s.num
    FROM cc_suggestions(p_pc) s
   WHERE NOT s.already AND (p_only IS NULL OR s.letter || s.num = ANY (p_only));
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

-- the usual departments for a plant function: those with catalogue templates for it (to pre-fill a new plant)
CREATE FUNCTION default_departments(p_tenant uuid, p_function text) RETURNS char(1)[] LANGUAGE sql STABLE
  SET search_path = erp, public AS $$
  SELECT coalesce(array_agg(DISTINCT t.letter ORDER BY t.letter), '{}')
    FROM cc_template t WHERE t.tenant_id = p_tenant AND t.active
     AND (t.plant_functions IS NULL OR p_function = ANY (t.plant_functions))
$$;

GRANT EXECUTE ON FUNCTION cc_suggestions(uuid), generate_cost_centres(uuid, text[]), default_departments(uuid, text) TO erp_app;
