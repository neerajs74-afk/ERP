-- 0005  Org structure amendments from the master-data review
--   * legal entity short code; business place SAP-style code and TDS section; plant function
--   * product segment beside unit segment; profit centre may belong to one plant
--   * optional structured coding per tenant:
--       plant  = 2 digits + LE short code                       (01XY)
--       PC     = plant code + unit segment letter + product letter (01XYPE)
--       CC     = PC code + department letter + 2 digits          (01XYPEA01)
--   * cost centre departments and templates, with a generator per profit centre
SET search_path = erp, public;

-- ---------------------------------------------------------------- attributes
ALTER TABLE tenant ADD COLUMN structured_codes boolean NOT NULL DEFAULT false;

ALTER TABLE legal_entity ADD COLUMN short_code varchar(2)
  CHECK (short_code ~ '^[A-Z0-9]{2}$');
ALTER TABLE legal_entity ADD CONSTRAINT le_short_code_uq UNIQUE (tenant_id, short_code);

ALTER TABLE business_place
  ADD COLUMN sap_code    varchar(4) CHECK (sap_code ~ '^[A-Z0-9]{4}$'),
  ADD COLUMN tds_section varchar(4) CHECK (tds_section ~ '^[A-Z0-9]{1,4}$');
ALTER TABLE business_place ADD CONSTRAINT bplace_sap_code_uq UNIQUE (tenant_id, sap_code);

CREATE TYPE plant_function AS ENUM ('ROF', 'COF', 'PPL', 'PKG', 'CNF', 'TRD', 'ISD');
COMMENT ON TYPE plant_function IS
  'ROF refinery, COF crushing/oil factory, PPL processing plant, PKG packaging, CNF carrying & forwarding, TRD trading, ISD input service distributor';
ALTER TABLE plant ADD COLUMN function plant_function;

-- ---------------------------------------------------------------- segments
CREATE TYPE segment_kind AS ENUM ('unit', 'product');
ALTER TABLE segment ADD COLUMN kind segment_kind NOT NULL DEFAULT 'unit';

ALTER TABLE profit_centre
  ADD COLUMN product_segment_id uuid,
  ADD COLUMN plant_id uuid,
  ADD FOREIGN KEY (tenant_id, product_segment_id) REFERENCES segment (tenant_id, segment_id),
  ADD FOREIGN KEY (tenant_id, plant_id) REFERENCES plant (tenant_id, plant_id);

ALTER TABLE journal_line ADD COLUMN product_segment_id uuid;

-- ---------------------------------------------------------------- code rules
CREATE FUNCTION structured(p_tenant uuid) RETURNS boolean LANGUAGE sql STABLE
  SET search_path = erp, public AS
$$ SELECT structured_codes FROM tenant WHERE tenant_id = p_tenant $$;

CREATE FUNCTION trg_plant_code() RETURNS trigger LANGUAGE plpgsql
  SET search_path = erp, public AS $$
DECLARE v_short text;
BEGIN
  IF structured(NEW.tenant_id) THEN
    SELECT short_code INTO v_short FROM legal_entity WHERE le_id = NEW.le_id;
    IF v_short IS NULL THEN
      RAISE EXCEPTION 'ERP-ORG-001: legal entity needs a short code before plants can be coded';
    END IF;
    IF NEW.code !~ ('^[0-9]{2}' || v_short || '$') THEN
      RAISE EXCEPTION 'ERP-ORG-002: plant code must be two digits followed by %, e.g. 01%', v_short, v_short;
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER plant_code BEFORE INSERT OR UPDATE OF code, le_id ON plant
  FOR EACH ROW EXECUTE FUNCTION trg_plant_code();

CREATE FUNCTION trg_segment_code() RETURNS trigger LANGUAGE plpgsql
  SET search_path = erp, public AS $$
BEGIN
  IF structured(NEW.tenant_id) AND NEW.code !~ '^[A-Z]$' THEN
    RAISE EXCEPTION 'ERP-ORG-003: with structured codes a segment code is one capital letter';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.kind <> OLD.kind
     AND EXISTS (SELECT 1 FROM profit_centre
                  WHERE segment_id = NEW.segment_id OR product_segment_id = NEW.segment_id) THEN
    RAISE EXCEPTION 'ERP-ORG-004: segment kind cannot change once profit centres use it';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER segment_code BEFORE INSERT OR UPDATE ON segment
  FOR EACH ROW EXECUTE FUNCTION trg_segment_code();

CREATE FUNCTION trg_pc_check() RETURNS trigger LANGUAGE plpgsql
  SET search_path = erp, public AS $$
DECLARE u segment; p segment; v_plant text;
BEGIN
  SELECT * INTO u FROM segment WHERE segment_id = NEW.segment_id;
  IF u.kind <> 'unit' THEN
    RAISE EXCEPTION 'ERP-ORG-005: % is a product segment; the main segment must be a unit segment', u.code;
  END IF;
  IF NEW.product_segment_id IS NOT NULL THEN
    SELECT * INTO p FROM segment WHERE segment_id = NEW.product_segment_id;
    IF p.kind <> 'product' THEN
      RAISE EXCEPTION 'ERP-ORG-006: % is not a product segment', p.code;
    END IF;
  END IF;
  IF structured(NEW.tenant_id) THEN
    IF NEW.plant_id IS NULL OR NEW.product_segment_id IS NULL THEN
      RAISE EXCEPTION 'ERP-ORG-007: with structured codes a profit centre needs a plant and a product segment';
    END IF;
    SELECT code INTO v_plant FROM plant WHERE plant_id = NEW.plant_id;
    IF NEW.code <> v_plant || u.code || p.code THEN
      RAISE EXCEPTION 'ERP-ORG-008: profit centre code must be %', v_plant || u.code || p.code;
    END IF;
  END IF;
  IF TG_OP = 'UPDATE'
     AND (NEW.segment_id, NEW.product_segment_id, NEW.plant_id)
         IS DISTINCT FROM (OLD.segment_id, OLD.product_segment_id, OLD.plant_id)
     AND EXISTS (SELECT 1 FROM journal_line WHERE pc_id = NEW.pc_id) THEN
    RAISE EXCEPTION 'ERP-ORG-009: segments and plant of a profit centre are fixed once it has postings';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pc_check BEFORE INSERT OR UPDATE ON profit_centre
  FOR EACH ROW EXECUTE FUNCTION trg_pc_check();

-- a plant profit centre is usable only in the plant's LE, and is assigned to it automatically
CREATE FUNCTION trg_pc_plant_le() RETURNS trigger LANGUAGE plpgsql
  SET search_path = erp, public AS $$
BEGIN
  IF NEW.plant_id IS NOT NULL THEN
    INSERT INTO profit_centre_le (tenant_id, pc_id, le_id)
    SELECT NEW.tenant_id, NEW.pc_id, le_id FROM plant WHERE plant_id = NEW.plant_id
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER pc_plant_le AFTER INSERT ON profit_centre
  FOR EACH ROW EXECUTE FUNCTION trg_pc_plant_le();

CREATE FUNCTION trg_pcle_check() RETURNS trigger LANGUAGE plpgsql
  SET search_path = erp, public AS $$
DECLARE v_le uuid;
BEGIN
  SELECT pl.le_id INTO v_le FROM profit_centre pc JOIN plant pl ON pl.plant_id = pc.plant_id
   WHERE pc.pc_id = NEW.pc_id;
  IF v_le IS NOT NULL AND v_le <> NEW.le_id THEN
    RAISE EXCEPTION 'ERP-ORG-010: a plant profit centre can be used only in its plant''s legal entity';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pcle_check BEFORE INSERT OR UPDATE ON profit_centre_le
  FOR EACH ROW EXECUTE FUNCTION trg_pcle_check();

-- ---------------------------------------------------------------- cost centre catalogue
CREATE TABLE cc_department (
  tenant_id uuid NOT NULL REFERENCES tenant,
  letter    char(1) NOT NULL CHECK (letter ~ '^[A-Z]$'),
  name      text NOT NULL,
  PRIMARY KEY (tenant_id, letter)
);

CREATE TABLE cc_template (
  tenant_id      uuid NOT NULL,
  letter         char(1) NOT NULL,
  num            char(2) NOT NULL CHECK (num ~ '^[0-9]{2}$'),
  name           text NOT NULL,
  unit_segments  text[],          -- unit segment codes it applies to; NULL = all
  active         boolean NOT NULL DEFAULT true,
  PRIMARY KEY (tenant_id, letter, num),
  FOREIGN KEY (tenant_id, letter) REFERENCES cc_department (tenant_id, letter)
);

ALTER TABLE cost_centre ADD COLUMN dept_letter char(1), ADD COLUMN template_num char(2),
  ADD FOREIGN KEY (tenant_id, dept_letter) REFERENCES cc_department (tenant_id, letter);

CREATE FUNCTION trg_cc_code() RETURNS trigger LANGUAGE plpgsql
  SET search_path = erp, public AS $$
DECLARE v_pc text;
BEGIN
  IF structured(NEW.tenant_id) THEN
    SELECT code INTO v_pc FROM profit_centre WHERE pc_id = NEW.pc_id;
    IF NEW.code !~ ('^' || v_pc || '[A-Z][0-9]{2}$') THEN
      RAISE EXCEPTION 'ERP-ORG-011: cost centre code must be % + department letter + two digits, e.g. %A01', v_pc, v_pc;
    END IF;
    NEW.dept_letter := substr(NEW.code, length(v_pc) + 1, 1);
    NEW.template_num := right(NEW.code, 2);
    IF NOT EXISTS (SELECT 1 FROM cc_department WHERE tenant_id = NEW.tenant_id AND letter = NEW.dept_letter) THEN
      RAISE EXCEPTION 'ERP-ORG-012: department % is not in the cost centre catalogue', NEW.dept_letter;
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER cc_code BEFORE INSERT OR UPDATE OF code, pc_id ON cost_centre
  FOR EACH ROW EXECUTE FUNCTION trg_cc_code();

-- Create the catalogue's cost centres for one profit centre (skips ones that exist). Returns how many were made.
CREATE FUNCTION generate_cost_centres(p_pc uuid) RETURNS integer LANGUAGE plpgsql
  SET search_path = erp, public AS $$
DECLARE pc profit_centre; v_unit text; v_le uuid; n integer;
BEGIN
  SELECT * INTO pc FROM profit_centre WHERE pc_id = p_pc;
  IF NOT FOUND THEN RAISE EXCEPTION 'ERP-ORG-013: profit centre not found'; END IF;
  SELECT code INTO v_unit FROM segment WHERE segment_id = pc.segment_id;
  SELECT min(le_id::text)::uuid INTO v_le FROM profit_centre_le WHERE pc_id = p_pc
   HAVING count(*) = 1;
  IF v_le IS NULL THEN
    RAISE EXCEPTION 'ERP-ORG-014: profit centre must be assigned to exactly one legal entity to generate cost centres';
  END IF;
  IF NOT user_can(current_app_user(), v_le, 'master.manage') THEN
    RAISE EXCEPTION 'ERP-ORG-015: master.manage needed';
  END IF;
  INSERT INTO cost_centre (tenant_id, le_id, pc_id, code, name, dept_letter, template_num)
  SELECT pc.tenant_id, v_le, p_pc, pc.code || t.letter || t.num, t.name, t.letter, t.num
    FROM cc_template t
   WHERE t.tenant_id = pc.tenant_id AND t.active
     AND (t.unit_segments IS NULL OR v_unit = ANY (t.unit_segments))
     AND NOT EXISTS (SELECT 1 FROM cost_centre c
                      WHERE c.tenant_id = pc.tenant_id AND c.code = pc.code || t.letter || t.num);
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

-- ---------------------------------------------------------------- product segment on lines
CREATE FUNCTION trg_line_product_segment() RETURNS trigger LANGUAGE plpgsql
  SET search_path = erp, public AS $$
BEGIN
  SELECT product_segment_id INTO NEW.product_segment_id FROM profit_centre WHERE pc_id = NEW.pc_id;
  RETURN NEW;
END $$;
CREATE TRIGGER line_product_segment BEFORE INSERT OR UPDATE ON journal_line
  FOR EACH ROW EXECUTE FUNCTION trg_line_product_segment();

-- ---------------------------------------------------------------- tenancy, audit, grants
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['cc_department', 'cc_template'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON %I
      USING (tenant_id = current_tenant()) WITH CHECK (tenant_id = current_tenant())$p$, t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO erp_app', t);
  END LOOP;
END $$;
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON cc_department FOR EACH ROW EXECUTE FUNCTION trg_audit('letter');
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON cc_template FOR EACH ROW EXECUTE FUNCTION trg_audit('num');
GRANT EXECUTE ON FUNCTION generate_cost_centres(uuid), structured(uuid) TO erp_app;

-- default departments for every new tenant (editable)
CREATE FUNCTION seed_cc_departments(p_tenant uuid) RETURNS void LANGUAGE sql
  SET search_path = erp, public AS $$
  INSERT INTO cc_department (tenant_id, letter, name) VALUES
   (p_tenant,'A','Administration'), (p_tenant,'B','Business operations'), (p_tenant,'C','CSR'),
   (p_tenant,'D','Finance & accounts'), (p_tenant,'E','Human resources'), (p_tenant,'F','Information technology'),
   (p_tenant,'G','Legal & compliance'), (p_tenant,'H','Logistics & supply chain'), (p_tenant,'I','Management'),
   (p_tenant,'J','Marketing & advertisement'), (p_tenant,'K','Packaging'), (p_tenant,'O','Sales')
  ON CONFLICT DO NOTHING
$$;
CREATE FUNCTION trg_tenant_cc_departments() RETURNS trigger LANGUAGE plpgsql
  SET search_path = erp, public AS $$
BEGIN PERFORM seed_cc_departments(NEW.tenant_id); RETURN NULL; END $$;
CREATE TRIGGER tenant_cc_departments AFTER INSERT ON tenant
  FOR EACH ROW EXECUTE FUNCTION trg_tenant_cc_departments();
SELECT seed_cc_departments(tenant_id) FROM tenant;
