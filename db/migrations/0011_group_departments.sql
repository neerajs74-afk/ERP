-- 0011  Departments under group control
--   * the group keeps one department list (letter = functional area; the cost centre's two digits are the
--     department / cost centre within it): name, definition, display order, active
--   * the group makes departments available to each legal entity; plants and cost centres use only those
--   * a department letter is fixed once cost centres or plants use it (codes carry the letter)
SET search_path = erp, public;

ALTER TABLE cc_department
  ADD COLUMN description text CHECK (length(description) <= 400),
  ADD COLUMN sort_order  smallint NOT NULL DEFAULT 0,
  ADD COLUMN active      boolean NOT NULL DEFAULT true;
UPDATE cc_department SET sort_order = ascii(letter) - 64;
COMMENT ON TABLE cc_department IS 'Group-level functional areas (one letter); the cost centre number (two digits) is the department / cost centre within it';

CREATE TABLE le_department (
  tenant_id uuid NOT NULL,
  le_id     uuid NOT NULL,
  letter    char(1) NOT NULL,
  PRIMARY KEY (tenant_id, le_id, letter),
  FOREIGN KEY (tenant_id, le_id) REFERENCES legal_entity (tenant_id, le_id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, letter) REFERENCES cc_department (tenant_id, letter)
);
ALTER TABLE le_department ENABLE ROW LEVEL SECURITY;
ALTER TABLE le_department FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON le_department USING (tenant_id = current_tenant()) WITH CHECK (tenant_id = current_tenant());
GRANT SELECT, INSERT, DELETE ON le_department TO erp_app;
GRANT DELETE ON cc_department TO erp_app;
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON le_department FOR EACH ROW EXECUTE FUNCTION trg_audit('letter');

-- existing entities keep every department they could use before
INSERT INTO le_department (tenant_id, le_id, letter)
SELECT e.tenant_id, e.le_id, d.letter FROM legal_entity e JOIN cc_department d ON d.tenant_id = e.tenant_id;

-- a new legal entity starts with the group's active departments (the group can then narrow it)
CREATE FUNCTION trg_le_default_departments() RETURNS trigger LANGUAGE plpgsql
  SET search_path = erp, public AS $$
BEGIN
  INSERT INTO le_department (tenant_id, le_id, letter)
  SELECT NEW.tenant_id, NEW.le_id, letter FROM cc_department WHERE tenant_id = NEW.tenant_id AND active;
  RETURN NULL;
END $$;
CREATE TRIGGER le_default_departments AFTER INSERT ON legal_entity FOR EACH ROW EXECUTE FUNCTION trg_le_default_departments();

-- plants and cost centres use only departments the LE has, and only active ones for new entries
CREATE FUNCTION trg_department_allowed() RETURNS trigger LANGUAGE plpgsql
  SET search_path = erp, public AS $$
DECLARE v_le uuid; v_letter char(1);
BEGIN
  IF TG_TABLE_NAME = 'plant_department' THEN
    SELECT le_id INTO v_le FROM plant WHERE plant_id = NEW.plant_id; v_letter := NEW.letter;
  ELSE
    IF NEW.dept_letter IS NULL THEN RETURN NEW; END IF;
    IF TG_OP = 'UPDATE' AND NEW.dept_letter IS NOT DISTINCT FROM OLD.dept_letter THEN RETURN NEW; END IF;
    v_le := NEW.le_id; v_letter := NEW.dept_letter;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM le_department WHERE le_id = v_le AND letter = v_letter) THEN
    RAISE EXCEPTION 'ERP-ORG-034: department % is not available to legal entity %', v_letter, (SELECT code FROM legal_entity WHERE le_id = v_le);
  END IF;
  IF EXISTS (SELECT 1 FROM cc_department WHERE tenant_id = NEW.tenant_id AND letter = v_letter AND NOT active) THEN
    RAISE EXCEPTION 'ERP-ORG-035: department % is inactive at group level', v_letter;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER department_allowed BEFORE INSERT ON plant_department FOR EACH ROW EXECUTE FUNCTION trg_department_allowed();
-- after cc_code (which derives dept_letter from the code): trigger names sort alphabetically
CREATE TRIGGER zz_department_allowed BEFORE INSERT OR UPDATE ON cost_centre FOR EACH ROW EXECUTE FUNCTION trg_department_allowed();

-- withdrawing a department from an LE: not while its plants or cost centres use it
CREATE FUNCTION trg_le_department_withdraw() RETURNS trigger LANGUAGE plpgsql
  SET search_path = erp, public AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM plant_department pd JOIN plant p ON p.plant_id = pd.plant_id WHERE p.le_id = OLD.le_id AND pd.letter = OLD.letter)
     OR EXISTS (SELECT 1 FROM cost_centre WHERE le_id = OLD.le_id AND dept_letter = OLD.letter) THEN
    RAISE EXCEPTION 'ERP-ORG-036: department % is in use at % (plants or cost centres); remove it there first',
      OLD.letter, (SELECT code FROM legal_entity WHERE le_id = OLD.le_id);
  END IF;
  RETURN OLD;
END $$;
CREATE TRIGGER le_department_withdraw BEFORE DELETE ON le_department FOR EACH ROW EXECUTE FUNCTION trg_le_department_withdraw();

-- a department letter is fixed (codes carry it); seed new tenants with an order
CREATE FUNCTION trg_department_letter_fixed() RETURNS trigger LANGUAGE plpgsql
  SET search_path = erp, public AS $$
BEGIN
  IF NEW.letter <> OLD.letter THEN RAISE EXCEPTION 'ERP-ORG-037: a department letter cannot change; add a new department instead'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER department_letter_fixed BEFORE UPDATE ON cc_department FOR EACH ROW EXECUTE FUNCTION trg_department_letter_fixed();
CREATE OR REPLACE FUNCTION seed_cc_departments(p_tenant uuid) RETURNS void LANGUAGE sql
  SET search_path = erp, public AS $$
  INSERT INTO cc_department (tenant_id, letter, name, sort_order) VALUES
   (p_tenant,'A','Administration',1), (p_tenant,'B','Business operations',2), (p_tenant,'C','CSR',3),
   (p_tenant,'D','Finance & accounts',4), (p_tenant,'E','Human resources',5), (p_tenant,'F','Information technology',6),
   (p_tenant,'G','Legal & compliance',7), (p_tenant,'H','Logistics & supply chain',8), (p_tenant,'I','Management',9),
   (p_tenant,'J','Marketing & advertisement',10), (p_tenant,'K','Packaging',11), (p_tenant,'O','Sales',15)
  ON CONFLICT DO NOTHING
$$;

-- suggestions and default departments respect the LE's departments and active departments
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
     AND EXISTS (SELECT 1 FROM plant_department pd WHERE pd.plant_id = pl.plant_id AND pd.letter = t.letter)
     AND EXISTS (SELECT 1 FROM le_department ld WHERE ld.le_id = pl.le_id AND ld.letter = t.letter)
   ORDER BY d.sort_order, t.letter, t.num
$$;

CREATE FUNCTION default_departments_le(p_le uuid, p_function text) RETURNS char(1)[] LANGUAGE sql STABLE
  SET search_path = erp, public AS $$
  SELECT coalesce(array_agg(DISTINCT t.letter ORDER BY t.letter), '{}')
    FROM cc_template t JOIN cc_department d ON d.tenant_id = t.tenant_id AND d.letter = t.letter AND d.active
    JOIN le_department ld ON ld.le_id = p_le AND ld.letter = t.letter
   WHERE t.active AND (t.plant_functions IS NULL OR p_function = ANY (t.plant_functions))
$$;
GRANT EXECUTE ON FUNCTION default_departments_le(uuid, text) TO erp_app;
