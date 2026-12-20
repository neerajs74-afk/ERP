-- 0016  Several profit centres per plant, plant-specific catalogue entries, top-down structure check
--   A. A catalogue entry can be restricted to named plants (e.g. one production line): cc_template_plant.
--      With no rows the entry is for every plant; with rows it can be allocated only at those plants.
--   B. A plant may run several lines of business: several profit centres per plant, one per segment + product
--      group, exactly one of them primary (for plant-wide items). The first profit centre of a plant is primary.
--   C. Department coverage is per plant: a department ticked on a plant needs an active cost centre in any of
--      the plant's profit centres.
--   D. v_org_gaps checks the structure top down: group -> legal entities -> GSTINs -> plants -> profit centres
--      -> cost centres, then the group's lists (segments, departments, catalogue). Column "level" orders it.
--   E. A plant must have a function.
SET search_path = erp, public;

-- ------------------------------------------------------------------ A. plant-specific catalogue entries
CREATE TABLE cc_template_plant (
  tenant_id uuid NOT NULL,
  letter    char(1) NOT NULL,
  num       char(2) NOT NULL,
  plant_id  uuid NOT NULL,
  PRIMARY KEY (tenant_id, letter, num, plant_id),
  FOREIGN KEY (tenant_id, letter, num) REFERENCES cc_template (tenant_id, letter, num) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, plant_id) REFERENCES plant (tenant_id, plant_id) ON DELETE CASCADE
);
ALTER TABLE cc_template_plant ENABLE ROW LEVEL SECURITY;
ALTER TABLE cc_template_plant FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON cc_template_plant USING (tenant_id = current_tenant()) WITH CHECK (tenant_id = current_tenant());
GRANT SELECT, INSERT, DELETE ON cc_template_plant TO erp_app, erp_system;
CREATE TRIGGER audit AFTER INSERT OR DELETE ON cc_template_plant FOR EACH ROW EXECUTE FUNCTION trg_audit('letter');

CREATE FUNCTION entry_allowed_at(p_tenant uuid, p_letter char(1), p_num char(2), p_plant uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = erp, public AS $$
  SELECT NOT EXISTS (SELECT 1 FROM cc_template_plant WHERE tenant_id = p_tenant AND letter = p_letter AND num = p_num)
      OR EXISTS (SELECT 1 FROM cc_template_plant WHERE tenant_id = p_tenant AND letter = p_letter AND num = p_num AND plant_id = p_plant)
$$;

CREATE OR REPLACE FUNCTION trg_cc_from_catalogue() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE t cc_template; v_plant uuid;
BEGIN
  SELECT * INTO t FROM cc_template WHERE tenant_id = NEW.tenant_id AND letter = NEW.dept_letter AND num = NEW.template_num;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ERP-ORG-039: % is not in the cost centre catalogue; add it to the catalogue first, then allocate it', NEW.dept_letter || NEW.template_num;
  END IF;
  IF TG_OP = 'INSERT' AND NOT t.active THEN
    RAISE EXCEPTION 'ERP-ORG-041: catalogue entry % is inactive', NEW.dept_letter || NEW.template_num;
  END IF;
  SELECT plant_id INTO v_plant FROM profit_centre WHERE pc_id = NEW.pc_id;
  IF NOT entry_allowed_at(NEW.tenant_id, NEW.dept_letter, NEW.template_num, v_plant) THEN
    RAISE EXCEPTION 'ERP-ORG-044: catalogue entry % is only for plants %',
      NEW.dept_letter || NEW.template_num,
      (SELECT string_agg(p.code, ', ' ORDER BY p.code) FROM cc_template_plant x JOIN plant p USING (plant_id)
        WHERE x.tenant_id = NEW.tenant_id AND x.letter = NEW.dept_letter AND x.num = NEW.template_num);
  END IF;
  NEW.name := t.name;
  NEW.description := t.description;
  RETURN NEW;
END $$;

-- changing an entry's plants must not strand existing allocations (checked at commit, so the list can be replaced)
CREATE FUNCTION trg_entry_plants_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r record; bad text;
BEGIN
  r := coalesce(NEW, OLD);
  SELECT string_agg(c.code, ', ' ORDER BY c.code) INTO bad
    FROM cost_centre c JOIN profit_centre pc ON pc.pc_id = c.pc_id
   WHERE c.tenant_id = r.tenant_id AND c.dept_letter = r.letter AND c.template_num = r.num
     AND NOT entry_allowed_at(r.tenant_id, r.letter, r.num, pc.plant_id);
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'ERP-ORG-045: entry % is allocated at plants outside the new list (%); keep those plants or remove the allocations first',
      r.letter || r.num, bad;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER entry_plants_check AFTER INSERT OR DELETE ON cc_template_plant
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION trg_entry_plants_check();

-- suggestions respect the restriction
CREATE OR REPLACE FUNCTION cc_suggestions(p_pc uuid)
RETURNS TABLE (letter char(1), num char(2), code text, name text, description text, department text, already boolean)
LANGUAGE sql STABLE SET search_path = erp, public AS $$
  SELECT t.letter, t.num, pc.code || t.letter || t.num, t.name, t.description, d.name,
         EXISTS (SELECT 1 FROM cost_centre c WHERE c.tenant_id = pc.tenant_id AND c.code = pc.code || t.letter || t.num)
    FROM profit_centre pc
    JOIN plant pl ON pl.plant_id = pc.plant_id
    JOIN segment u ON u.segment_id = pc.segment_id
    JOIN cc_template t ON t.tenant_id = pc.tenant_id AND t.active
    JOIN cc_department d ON d.tenant_id = t.tenant_id AND d.letter = t.letter AND d.active
   WHERE pc.pc_id = p_pc
     AND (t.unit_segments IS NULL OR u.code = ANY (t.unit_segments))
     AND (t.plant_functions IS NULL OR pl.function::text = ANY (t.plant_functions))
     AND entry_allowed_at(t.tenant_id, t.letter, t.num, pl.plant_id)
     AND EXISTS (SELECT 1 FROM plant_department pd WHERE pd.plant_id = pl.plant_id AND pd.letter = t.letter)
     AND EXISTS (SELECT 1 FROM le_department ld WHERE ld.le_id = pl.le_id AND ld.letter = t.letter)
   ORDER BY d.sort_order, t.letter, t.num
$$;

-- ------------------------------------------------------------------ B. several profit centres per plant
ALTER TABLE profit_centre DROP CONSTRAINT pc_one_per_plant;
ALTER TABLE profit_centre ADD CONSTRAINT pc_plant_line_uq UNIQUE (tenant_id, plant_id, segment_id, product_segment_id);
ALTER TABLE profit_centre ADD COLUMN is_primary boolean NOT NULL DEFAULT false;
UPDATE profit_centre SET is_primary = true;          -- until now every plant had exactly one
CREATE UNIQUE INDEX pc_one_primary_per_plant ON profit_centre (tenant_id, plant_id) WHERE is_primary;

CREATE FUNCTION trg_pc_primary() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NOT EXISTS (SELECT 1 FROM profit_centre WHERE plant_id = NEW.plant_id AND is_primary) THEN NEW.is_primary := true; END IF;
    RETURN NEW;
  END IF;
  -- deleting the primary: the oldest remaining active profit centre of the plant becomes primary
  IF OLD.is_primary THEN
    UPDATE profit_centre SET is_primary = true
     WHERE pc_id = (SELECT pc_id FROM profit_centre WHERE plant_id = OLD.plant_id AND pc_id <> OLD.pc_id
                     ORDER BY blocked, code LIMIT 1);
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER pc_primary_ins BEFORE INSERT ON profit_centre FOR EACH ROW EXECUTE FUNCTION trg_pc_primary();
CREATE TRIGGER pc_primary_del AFTER DELETE ON profit_centre FOR EACH ROW EXECUTE FUNCTION trg_pc_primary();

CREATE FUNCTION set_primary_profit_centre(p_pc uuid) RETURNS void LANGUAGE plpgsql SET search_path = erp, public AS $$
DECLARE v_plant uuid; v_blocked boolean;
BEGIN
  SELECT plant_id, blocked INTO v_plant, v_blocked FROM profit_centre WHERE pc_id = p_pc;
  IF NOT FOUND THEN RAISE EXCEPTION 'ERP-ORG-013: profit centre not found'; END IF;
  IF v_blocked THEN RAISE EXCEPTION 'ERP-ORG-046: an inactive profit centre cannot be the plant''s primary one'; END IF;
  UPDATE profit_centre SET is_primary = false WHERE plant_id = v_plant AND is_primary AND pc_id <> p_pc;
  UPDATE profit_centre SET is_primary = true WHERE pc_id = p_pc;
END $$;
GRANT EXECUTE ON FUNCTION set_primary_profit_centre(uuid) TO erp_app;

-- ------------------------------------------------------------------ E. plants need a function
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM plant WHERE function IS NULL) THEN
    RAISE EXCEPTION 'plants without a function: % (set them before this migration)', (SELECT string_agg(code, ', ') FROM plant WHERE function IS NULL);
  END IF;
END $$;
ALTER TABLE plant ALTER COLUMN function SET NOT NULL;

-- ------------------------------------------------------------------ C. coverage views
DROP VIEW v_org_gaps;
DROP VIEW v_pc_coverage;
DROP VIEW v_pc_department;

-- per plant and department: ticked? cost centres across all the plant's profit centres
CREATE VIEW v_plant_department WITH (security_invoker = true) AS
SELECT pl.tenant_id, pl.code AS plant, pl.active AS plant_active, d.letter, d.name AS department, d.active AS department_active,
       EXISTS (SELECT 1 FROM plant_department pd WHERE pd.plant_id = pl.plant_id AND pd.letter = d.letter) AS ticked,
       (SELECT count(*) FROM cost_centre c JOIN profit_centre pc ON pc.pc_id = c.pc_id
         WHERE pc.plant_id = pl.plant_id AND c.dept_letter = d.letter AND NOT c.blocked AND NOT pc.blocked)::int AS cc_active,
       (SELECT code FROM profit_centre pc WHERE pc.plant_id = pl.plant_id AND pc.is_primary) AS primary_pc
  FROM plant pl JOIN cc_department d ON d.tenant_id = pl.tenant_id
 WHERE EXISTS (SELECT 1 FROM plant_department pd WHERE pd.plant_id = pl.plant_id AND pd.letter = d.letter)
    OR EXISTS (SELECT 1 FROM cost_centre c JOIN profit_centre pc ON pc.pc_id = c.pc_id WHERE pc.plant_id = pl.plant_id AND c.dept_letter = d.letter);

-- per profit centre and department (matrix): this profit centre's cost centres, and the plant-level picture
CREATE VIEW v_pc_department WITH (security_invoker = true) AS
SELECT pc.tenant_id, pc.code AS profit_centre, pl.code AS plant, d.letter, d.name AS department, d.active AS department_active,
       NOT pc.blocked AS pc_active, pc.is_primary,
       EXISTS (SELECT 1 FROM plant_department pd WHERE pd.plant_id = pc.plant_id AND pd.letter = d.letter) AS ticked,
       (SELECT count(*) FROM cost_centre c WHERE c.pc_id = pc.pc_id AND c.dept_letter = d.letter AND NOT c.blocked)::int AS cc_active,
       (SELECT count(*) FROM cost_centre c WHERE c.pc_id = pc.pc_id AND c.dept_letter = d.letter AND c.blocked)::int     AS cc_inactive,
       (SELECT cc_active FROM v_plant_department x WHERE x.plant = pl.code AND x.letter = d.letter) AS plant_cc_active
  FROM profit_centre pc
  JOIN plant pl ON pl.plant_id = pc.plant_id
  JOIN cc_department d ON d.tenant_id = pc.tenant_id
 WHERE EXISTS (SELECT 1 FROM plant_department pd WHERE pd.plant_id = pc.plant_id AND pd.letter = d.letter)
    OR EXISTS (SELECT 1 FROM cost_centre c WHERE c.pc_id = pc.pc_id AND c.dept_letter = d.letter);

-- per profit centre; department gaps are plant-level and shown on the plant's primary profit centre
CREATE VIEW v_pc_coverage WITH (security_invoker = true) AS
SELECT pc.tenant_id, pc.code AS profit_centre, pc.name, pl.code AS plant, le.code AS le, NOT pc.blocked AS active,
       count(cc.cc_id) FILTER (WHERE NOT cc.blocked)::int AS cc_active,
       count(cc.cc_id) FILTER (WHERE cc.blocked)::int     AS cc_inactive,
       coalesce((SELECT array_agg(DISTINCT c2.dept_letter ORDER BY c2.dept_letter) FROM cost_centre c2
                  WHERE c2.pc_id = pc.pc_id AND NOT c2.blocked), '{}') AS departments_covered,
       CASE WHEN pc.is_primary THEN coalesce((SELECT array_agg(x.letter ORDER BY x.letter) FROM v_plant_department x
                  WHERE x.plant = pl.code AND x.ticked AND x.cc_active = 0), '{}') ELSE '{}' END AS departments_open,
       CASE WHEN pc.blocked THEN 'inactive'
            WHEN count(cc.cc_id) FILTER (WHERE NOT cc.blocked) > 0 THEN 'ok'
            WHEN count(cc.cc_id) > 0 THEN 'only_inactive'
            ELSE 'none' END AS status,
       CASE WHEN pc.is_primary THEN coalesce((SELECT array_agg(x.letter ORDER BY x.letter) FROM v_plant_department x
                  WHERE x.plant = pl.code AND x.ticked AND x.cc_active = 0 AND x.department_active), '{}') ELSE '{}' END AS departments_gap,
       CASE WHEN pc.is_primary THEN coalesce((SELECT array_agg(x.letter ORDER BY x.letter) FROM v_plant_department x
                  WHERE x.plant = pl.code AND x.ticked AND x.cc_active = 0 AND NOT x.department_active), '{}') ELSE '{}' END AS departments_info,
       pc.is_primary
  FROM profit_centre pc
  JOIN plant pl ON pl.plant_id = pc.plant_id
  JOIN legal_entity le ON le.le_id = pl.le_id
  LEFT JOIN cost_centre cc ON cc.pc_id = pc.pc_id
 GROUP BY pc.tenant_id, pc.pc_id, pc.code, pc.name, pl.code, le.code, pc.blocked, pc.is_primary;

-- ------------------------------------------------------------------ D. top-down structure check
CREATE VIEW v_org_gaps WITH (security_invoker = true) AS
-- 1 group
SELECT t.tenant_id, 'error' AS severity, 'group' AS object, t.code AS code, 'No active legal entity' AS issue,
       'Add a legal entity' AS fix, 1 AS level, 10 AS sort
  FROM tenant t WHERE t.tenant_id = current_tenant() AND NOT EXISTS (SELECT 1 FROM legal_entity e WHERE e.tenant_id = t.tenant_id AND e.active)
UNION ALL
SELECT t.tenant_id, 'error', 'group', t.code, 'No active segment (type of business)', 'Add a segment', 1, 11
  FROM tenant t WHERE t.tenant_id = current_tenant() AND NOT EXISTS (SELECT 1 FROM segment s WHERE s.tenant_id = t.tenant_id AND s.kind = 'unit' AND s.active)
UNION ALL
SELECT t.tenant_id, 'error', 'group', t.code, 'No active product group (line of business)', 'Add a product group', 1, 12
  FROM tenant t WHERE t.tenant_id = current_tenant() AND NOT EXISTS (SELECT 1 FROM segment s WHERE s.tenant_id = t.tenant_id AND s.kind = 'product' AND s.active)
UNION ALL
SELECT t.tenant_id, 'warning', 'group', t.code, 'Group office address missing', 'Edit the group details', 1, 13
  FROM tenant t WHERE t.tenant_id = current_tenant() AND t.address_id IS NULL
-- 2 legal entities
UNION ALL
SELECT e.tenant_id, 'error', 'legal_entity', e.code, 'No active GSTIN', 'Add a GSTIN (business place) for the entity', 2, 20
  FROM legal_entity e WHERE e.active AND NOT EXISTS (SELECT 1 FROM business_place b WHERE b.le_id = e.le_id AND b.active)
UNION ALL
SELECT e.tenant_id, 'error', 'legal_entity', e.code, 'No active plant', 'Add a plant under one of its GSTINs', 2, 21
  FROM legal_entity e WHERE e.active AND NOT EXISTS (SELECT 1 FROM plant p WHERE p.le_id = e.le_id AND p.active)
UNION ALL
SELECT e.tenant_id, 'warning', 'legal_entity', e.code, 'Registered office address missing', 'Edit the legal entity', 2, 22
  FROM legal_entity e WHERE e.active AND e.reg_address_id IS NULL
UNION ALL
SELECT e.tenant_id, 'warning', 'legal_entity', e.code,
       CASE e.entity_type WHEN 'company' THEN 'CIN missing' WHEN 'llp' THEN 'LLPIN missing' ELSE 'Registration number missing' END,
       'Edit the legal entity', 2, 23
  FROM legal_entity e WHERE e.active AND coalesce(e.registration_no, '') = '' AND e.entity_type IN ('company', 'llp')
UNION ALL
SELECT e.tenant_id, 'warning', 'legal_entity', e.code, 'TAN missing (needed to deduct TDS)', 'Edit the legal entity', 2, 24
  FROM legal_entity e WHERE e.active AND coalesce(e.tan, '') = ''
UNION ALL
SELECT e.tenant_id, 'warning', 'legal_entity', e.code, 'No departments given by the group', 'Tick departments for it on the Departments tab', 2, 25
  FROM legal_entity e WHERE e.active AND NOT EXISTS (SELECT 1 FROM le_department d WHERE d.le_id = e.le_id)
-- 3 GSTINs
UNION ALL
SELECT b.tenant_id, 'warning', 'business_place', b.code, 'Address missing', 'Edit the GSTIN and add its address', 3, 30
  FROM business_place b WHERE b.active AND b.address_id IS NULL
UNION ALL
SELECT b.tenant_id, 'info', 'business_place', b.code, 'No plant works under this GSTIN yet', 'Add a plant under it when one starts', 3, 31
  FROM business_place b WHERE b.active AND NOT EXISTS (SELECT 1 FROM plant p WHERE p.bplace_id = b.bplace_id AND p.active)
-- 4 plants
UNION ALL
SELECT p.tenant_id, 'error', 'plant', p.code, 'Its GSTIN ' || b.code || ' is inactive', 'Reactivate the GSTIN or move the plant', 4, 40
  FROM plant p JOIN business_place b ON b.bplace_id = p.bplace_id WHERE p.active AND NOT b.active
UNION ALL
SELECT p.tenant_id, 'error', 'plant', p.code, 'No profit centre: the plant operates in no segment and product group',
       'Choose its segment and product group on the plant', 4, 41
  FROM plant p WHERE p.active AND NOT EXISTS (SELECT 1 FROM profit_centre pc WHERE pc.plant_id = p.plant_id AND NOT pc.blocked)
UNION ALL
SELECT p.tenant_id, 'warning', 'plant', p.code, 'Its primary profit centre is inactive', 'Make an active profit centre primary', 4, 42
  FROM plant p WHERE p.active AND EXISTS (SELECT 1 FROM profit_centre pc WHERE pc.plant_id = p.plant_id AND pc.is_primary AND pc.blocked)
   AND EXISTS (SELECT 1 FROM profit_centre pc WHERE pc.plant_id = p.plant_id AND NOT pc.blocked)
UNION ALL
SELECT p.tenant_id, 'warning', 'plant', p.code, 'Address missing', 'Edit the plant and add its address', 4, 43
  FROM plant p WHERE p.active AND p.address_id IS NULL
UNION ALL
SELECT p.tenant_id, 'warning', 'plant', p.code, 'No departments chosen, so no cost centres are suggested', 'Tick its departments on the plant', 4, 44
  FROM plant p WHERE p.active AND NOT EXISTS (SELECT 1 FROM plant_department d WHERE d.plant_id = p.plant_id)
UNION ALL
SELECT x.tenant_id, 'error', 'plant', x.plant,
       'Department ' || x.letter || ' (' || x.department || ') is ticked but none of the plant''s profit centres has an active cost centre for it',
       'Allocate a cost centre for it, or untick the department on the plant', 4, 45
  FROM v_plant_department x WHERE x.plant_active AND x.ticked AND x.cc_active = 0 AND x.department_active
UNION ALL
SELECT x.tenant_id, 'info', 'plant', x.plant,
       'Department ' || x.letter || ' (' || x.department || ') is inactive and has no cost centre here',
       'Nothing to do while the department is inactive; untick it on the plant if it is no longer needed', 4, 46
  FROM v_plant_department x WHERE x.plant_active AND x.ticked AND x.cc_active = 0 AND NOT x.department_active
-- 5 profit centres
UNION ALL
SELECT tenant_id, 'error', 'profit_centre', profit_centre,
       CASE status WHEN 'none' THEN 'No cost centre: expense and income cannot be posted to it'
                   ELSE 'Only inactive cost centres: expense and income cannot be posted to it' END,
       'Allocate cost centres from the catalogue', 5, 50
  FROM v_pc_coverage WHERE status IN ('none', 'only_inactive')
UNION ALL
SELECT pc.tenant_id, 'warning', 'profit_centre', pc.code, 'Its segment or product group is inactive', 'Reactivate it, or deactivate the profit centre', 5, 51
  FROM profit_centre pc WHERE NOT pc.blocked
   AND EXISTS (SELECT 1 FROM segment s WHERE s.segment_id IN (pc.segment_id, pc.product_segment_id) AND NOT s.active)
-- 7 the group's lists
UNION ALL
SELECT tenant_id, 'warning', CASE kind WHEN 'unit' THEN 'segment' ELSE 'product_group' END, code, 'Definition missing', 'Edit it and add a definition', 7, 70
  FROM segment WHERE active AND coalesce(description, '') = ''
UNION ALL
SELECT tenant_id, 'warning', 'department', letter, 'Definition missing', 'Edit it and add a definition', 7, 71
  FROM cc_department WHERE active AND coalesce(description, '') = ''
UNION ALL
SELECT tenant_id, 'warning', 'catalogue_entry', letter || num, 'Definition missing', 'Edit the catalogue entry and add a definition', 7, 72
  FROM cc_template WHERE active AND coalesce(description, '') = ''
UNION ALL
SELECT d.tenant_id, 'info', 'department', d.letter, 'No catalogue entries yet, so nothing can be allocated', 'Add entries for it in the catalogue', 7, 73
  FROM cc_department d WHERE d.active AND NOT EXISTS (SELECT 1 FROM cc_template t WHERE t.tenant_id = d.tenant_id AND t.letter = d.letter AND t.active)
UNION ALL
SELECT u.tenant_id, 'info', 'department', u.letter, 'Given to ' || le || ' but no plant of ' || le || ' uses it',
       'Tick it on a plant when it is needed, or withdraw it from the entity on the Departments tab', 7, 74
  FROM v_department_usage u, unnest(u.unused_by) le WHERE u.active
UNION ALL
SELECT t.tenant_id, 'info', 'catalogue_entry', t.letter || t.num, 'Restricted to plants that are all inactive', 'Add an active plant to it, or deactivate the entry', 7, 75
  FROM cc_template t WHERE t.active AND EXISTS (SELECT 1 FROM cc_template_plant x WHERE x.tenant_id = t.tenant_id AND x.letter = t.letter AND x.num = t.num)
   AND NOT EXISTS (SELECT 1 FROM cc_template_plant x JOIN plant p USING (plant_id) WHERE x.tenant_id = t.tenant_id AND x.letter = t.letter AND x.num = t.num AND p.active);

GRANT SELECT ON v_plant_department, v_pc_department, v_pc_coverage, v_org_gaps TO erp_app;
