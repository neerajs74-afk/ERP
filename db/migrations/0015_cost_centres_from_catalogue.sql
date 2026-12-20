-- 0015  Cost centres are allocated from the catalogue, never typed in
--   * the catalogue holds, for each department letter d, its own list of numbers xx with a name and definition
--   * a cost centre is the allocation of one catalogue entry dxx to a profit centre: code = profit centre + dxx
--   * any dxx can be allocated to any profit centre (no plant-function limit), as long as the department is
--     available to the profit centre's legal entity (0011) and the entry is active
--   * name and definition always come from the catalogue entry; changing the entry updates every allocation
--   * allocate_cost_centres(pc, '{D01,D02}') allocates several at once and ticks the department on the plant
SET search_path = erp, public;

-- every existing cost centre must match a catalogue entry
DO $$ DECLARE bad text; BEGIN
  SELECT string_agg(c.code, ', ') INTO bad FROM cost_centre c
   WHERE NOT EXISTS (SELECT 1 FROM cc_template t WHERE t.tenant_id = c.tenant_id AND t.letter = c.dept_letter AND t.num = c.template_num);
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'cost centres without a catalogue entry: % (add the entries to the catalogue first)', bad;
  END IF;
END $$;

CREATE FUNCTION trg_cc_from_catalogue() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE t cc_template;
BEGIN
  SELECT * INTO t FROM cc_template WHERE tenant_id = NEW.tenant_id AND letter = NEW.dept_letter AND num = NEW.template_num;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ERP-ORG-039: % is not in the cost centre catalogue; add it to the catalogue first, then allocate it', NEW.dept_letter || NEW.template_num;
  END IF;
  IF TG_OP = 'INSERT' AND NOT t.active THEN
    RAISE EXCEPTION 'ERP-ORG-041: catalogue entry % is inactive', NEW.dept_letter || NEW.template_num;
  END IF;
  NEW.name := t.name;
  NEW.description := t.description;
  RETURN NEW;
END $$;
-- named to run after cc_code (which derives the department and number) and zz_department_allowed
CREATE TRIGGER zzz_cc_from_catalogue BEFORE INSERT OR UPDATE OF name, description, code, pc_id ON cost_centre
  FOR EACH ROW EXECUTE FUNCTION trg_cc_from_catalogue();

-- bring existing names and definitions in line with the catalogue
UPDATE cost_centre c SET name = t.name, description = t.description
  FROM cc_template t WHERE t.tenant_id = c.tenant_id AND t.letter = c.dept_letter AND t.num = c.template_num
   AND (c.name, coalesce(c.description, '')) IS DISTINCT FROM (t.name, coalesce(t.description, ''));

ALTER TABLE cost_centre ALTER COLUMN dept_letter SET NOT NULL, ALTER COLUMN template_num SET NOT NULL,
  ADD CONSTRAINT cost_centre_catalogue_fk FOREIGN KEY (tenant_id, dept_letter, template_num)
      REFERENCES cc_template (tenant_id, letter, num);

-- a change to a catalogue entry's name or definition flows to every allocation
CREATE FUNCTION trg_template_to_cc() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE cost_centre SET name = NEW.name, description = NEW.description
   WHERE tenant_id = NEW.tenant_id AND dept_letter = NEW.letter AND template_num = NEW.num;
  RETURN NULL;
END $$;
CREATE TRIGGER template_to_cc AFTER UPDATE OF name, description ON cc_template
  FOR EACH ROW WHEN ((OLD.name, OLD.description) IS DISTINCT FROM (NEW.name, NEW.description))
  EXECUTE FUNCTION trg_template_to_cc();

-- allocate catalogue entries to a profit centre
CREATE FUNCTION allocate_cost_centres(p_pc uuid, p_entries text[]) RETURNS integer LANGUAGE plpgsql
  SET search_path = erp, public AS $$
DECLARE pc profit_centre; v_le uuid; n integer; v_e text;
BEGIN
  SELECT * INTO pc FROM profit_centre WHERE pc_id = p_pc;
  IF NOT FOUND THEN RAISE EXCEPTION 'ERP-ORG-013: profit centre not found'; END IF;
  SELECT min(le_id::text)::uuid INTO v_le FROM profit_centre_le WHERE pc_id = p_pc HAVING count(*) = 1;
  IF v_le IS NULL THEN RAISE EXCEPTION 'ERP-ORG-014: profit centre must be assigned to exactly one legal entity'; END IF;
  IF NOT user_can(current_app_user(), v_le, 'master.manage') THEN RAISE EXCEPTION 'ERP-ORG-015: master.manage needed'; END IF;
  IF coalesce(cardinality(p_entries), 0) = 0 THEN RAISE EXCEPTION 'ERP-ORG-042: choose at least one cost centre to allocate'; END IF;
  FOREACH v_e IN ARRAY p_entries LOOP
    IF v_e !~ '^[A-Z][0-9]{2}$' THEN RAISE EXCEPTION 'ERP-ORG-039: % is not a catalogue entry (letter + two digits)', v_e; END IF;
    IF EXISTS (SELECT 1 FROM cost_centre WHERE pc_id = p_pc AND code = pc.code || v_e) THEN
      RAISE EXCEPTION 'ERP-ORG-040: % is already allocated to profit centre % (%)', v_e, pc.code, pc.code || v_e;
    END IF;
  END LOOP;
  INSERT INTO cost_centre (tenant_id, le_id, pc_id, code, name)
  SELECT pc.tenant_id, v_le, p_pc, pc.code || x.entry, x.entry FROM unnest(p_entries) AS x(entry);     -- name is replaced from the catalogue
  GET DIAGNOSTICS n = ROW_COUNT;
  -- keep the plant's department ticks in line, so suggestions and coverage checks include them
  INSERT INTO plant_department (tenant_id, plant_id, letter)
  SELECT DISTINCT pc.tenant_id, pc.plant_id, left(x.entry, 1) FROM unnest(p_entries) AS x(entry)
  ON CONFLICT DO NOTHING;
  RETURN n;
END $$;
GRANT EXECUTE ON FUNCTION allocate_cost_centres(uuid, text[]) TO erp_app;
