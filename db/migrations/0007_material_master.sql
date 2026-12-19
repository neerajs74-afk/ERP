-- 0007  Material master (Phase 1)
--   * units of measure with conversions inside a dimension; alternative units per material
--   * material types with their own 10-digit number range, price control, valuation class
--   * material: number drawn from the type's range, material group (pair-coded), HSN, weights, batch, shelf life
--   * plant extension: valuation per plant (moving average or standard price), procurement and MRP data
SET search_path = erp, public;

-- ------------------------------------------------------------------ units of measure (global)
CREATE TYPE uom_dimension AS ENUM ('count', 'mass', 'volume', 'length', 'area', 'time');
CREATE TABLE uom (
  code       varchar(3) PRIMARY KEY,           -- EA, KG, MT ...
  name       text NOT NULL,
  dimension  uom_dimension NOT NULL,
  to_base    numeric(20,10) NOT NULL CHECK (to_base > 0),   -- factor to the dimension's base (EA, KG, L, M, M2, H)
  uqc        varchar(3)                         -- GST unit quantity code for returns and e-invoices
);
INSERT INTO uom VALUES
 ('EA', 'Each',       'count',  1,       'NOS'), ('PC', 'Piece',     'count', 1, 'PCS'),
 ('G',  'Gram',       'mass',   0.001,   'GMS'), ('KG', 'Kilogram',  'mass',  1, 'KGS'),
 ('QTL','Quintal',    'mass',   100,     'QTL'), ('MT', 'Tonne',     'mass',  1000, 'MTS'),
 ('ML', 'Millilitre', 'volume', 0.001,   'MLT'), ('L',  'Litre',     'volume', 1, 'LTR'),
 ('KL', 'Kilolitre',  'volume', 1000,    'KLR'),
 ('MM', 'Millimetre', 'length', 0.001,   'MTR'), ('M',  'Metre',     'length', 1, 'MTR'),
 ('M2', 'Square metre','area',  1,       'SQM'), ('H',  'Hour',      'time',  1, 'OTH');
GRANT SELECT ON uom TO erp_app;

-- ------------------------------------------------------------------ material types
CREATE TYPE price_control AS ENUM ('V', 'S');   -- V moving average, S standard price
CREATE TABLE material_type (
  tenant_id        uuid NOT NULL REFERENCES tenant,
  code             varchar(4) NOT NULL CHECK (code ~ '^[A-Z][A-Z0-9]{3}$'),
  name             text NOT NULL,
  range_from       bigint NOT NULL,
  range_to         bigint NOT NULL,
  next_number      bigint NOT NULL,
  price_control    price_control NOT NULL,
  valuation_class  varchar(4) NOT NULL,
  valuated         boolean NOT NULL DEFAULT true,
  can_buy          boolean NOT NULL DEFAULT true,
  can_make         boolean NOT NULL DEFAULT false,
  can_sell         boolean NOT NULL DEFAULT false,
  PRIMARY KEY (tenant_id, code),
  CHECK (range_from BETWEEN 1000000000 AND 9999999999 AND range_to BETWEEN range_from AND 9999999999),
  CHECK (next_number BETWEEN range_from AND range_to + 1)
);

-- ranges of one tenant may not overlap; a used range may not shrink below numbers already given
CREATE FUNCTION trg_material_type_check() RETURNS trigger LANGUAGE plpgsql
  SET search_path = erp, public AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM material_type t WHERE t.tenant_id = NEW.tenant_id AND t.code <> NEW.code
              AND int8range(t.range_from, t.range_to, '[]') && int8range(NEW.range_from, NEW.range_to, '[]')) THEN
    RAISE EXCEPTION 'ERP-MAT-020: number range %-% overlaps another material type', NEW.range_from, NEW.range_to;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NEW.next_number < OLD.next_number THEN
      RAISE EXCEPTION 'ERP-MAT-021: the next number of a material type never goes back';
    END IF;
    IF OLD.next_number > OLD.range_from AND (NEW.range_from <> OLD.range_from) THEN
      RAISE EXCEPTION 'ERP-MAT-022: the range start of a used material type is fixed';
    END IF;
    IF (NEW.price_control, NEW.valuated) IS DISTINCT FROM (OLD.price_control, OLD.valuated)
       AND EXISTS (SELECT 1 FROM material m WHERE m.tenant_id = NEW.tenant_id AND m.material_type = NEW.code) THEN
      RAISE EXCEPTION 'ERP-MAT-023: price control and valuation of a material type are fixed once materials use it';
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- ------------------------------------------------------------------ material
CREATE TABLE material (
  material_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL,
  code            varchar(10) NOT NULL,           -- from the type's range, or given within it
  material_type   varchar(4) NOT NULL,
  mg_id           uuid NOT NULL,                  -- material group (pair-coded)
  description     text NOT NULL CHECK (length(description) BETWEEN 2 AND 120),
  base_uom        varchar(3) NOT NULL REFERENCES uom,
  hsn_code        varchar(8) CHECK (hsn_code ~ '^([0-9]{4}|[0-9]{6}|[0-9]{8})$'),
  net_weight      numeric(15,3) CHECK (net_weight >= 0),
  gross_weight    numeric(15,3) CHECK (gross_weight >= 0),
  weight_uom      varchar(3) REFERENCES uom,
  batch_managed   boolean NOT NULL DEFAULT false,
  shelf_life_days integer CHECK (shelf_life_days > 0),
  blocked         boolean NOT NULL DEFAULT false,
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code), UNIQUE (tenant_id, material_id),
  FOREIGN KEY (tenant_id, material_type) REFERENCES material_type (tenant_id, code),
  FOREIGN KEY (tenant_id, mg_id) REFERENCES material_group (tenant_id, mg_id),
  CHECK (gross_weight IS NULL OR net_weight IS NULL OR gross_weight >= net_weight),
  CHECK ((net_weight IS NULL AND gross_weight IS NULL) OR weight_uom IS NOT NULL),
  CHECK (shelf_life_days IS NULL OR batch_managed)
);

CREATE FUNCTION trg_material_check() RETURNS trigger LANGUAGE plpgsql
  SET search_path = erp, public AS $$
DECLARE t material_type; v_n bigint;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.code <> OLD.code THEN RAISE EXCEPTION 'ERP-MAT-030: a material number cannot be changed'; END IF;
    IF NEW.material_type <> OLD.material_type AND EXISTS (SELECT 1 FROM material_plant WHERE material_id = NEW.material_id) THEN
      RAISE EXCEPTION 'ERP-MAT-031: the material type is fixed once the material is extended to a plant';
    END IF;
    IF NEW.base_uom <> OLD.base_uom AND EXISTS (SELECT 1 FROM material_plant WHERE material_id = NEW.material_id) THEN
      RAISE EXCEPTION 'ERP-MAT-032: the base unit is fixed once the material is extended to a plant';
    END IF;
  END IF;
  IF TG_OP = 'INSERT' THEN
    SELECT * INTO t FROM material_type WHERE tenant_id = NEW.tenant_id AND code = NEW.material_type FOR UPDATE;
    IF NEW.code IS NULL OR NEW.code = '' THEN      -- internal numbering, gap-free
      IF t.next_number > t.range_to THEN
        RAISE EXCEPTION 'ERP-MAT-033: number range of % is exhausted', t.code;
      END IF;
      NEW.code := t.next_number::text;
      UPDATE material_type SET next_number = next_number + 1 WHERE tenant_id = t.tenant_id AND code = t.code;
    ELSE                                            -- given number must lie in the type's range
      IF NEW.code !~ '^[0-9]{10}$' THEN RAISE EXCEPTION 'ERP-MAT-034: a material number has 10 digits'; END IF;
      v_n := NEW.code::bigint;
      IF v_n NOT BETWEEN t.range_from AND t.range_to THEN
        RAISE EXCEPTION 'ERP-MAT-035: % is outside the % range %-%', NEW.code, t.code, t.range_from, t.range_to;
      END IF;
      IF v_n >= t.next_number THEN
        UPDATE material_type SET next_number = v_n + 1 WHERE tenant_id = t.tenant_id AND code = t.code;
      END IF;
    END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM material_group WHERE mg_id = NEW.mg_id AND blocked) AND
     (TG_OP = 'INSERT' OR NEW.mg_id <> OLD.mg_id) THEN
    RAISE EXCEPTION 'ERP-MAT-036: material group is blocked';
  END IF;
  IF NEW.weight_uom IS NOT NULL AND (SELECT dimension FROM uom WHERE code = NEW.weight_uom) <> 'mass' THEN
    RAISE EXCEPTION 'ERP-MAT-037: weight unit must be a unit of mass';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER material_check BEFORE INSERT OR UPDATE ON material
  FOR EACH ROW EXECUTE FUNCTION trg_material_check();

-- alternative units: 1 <alt_uom> = numerator / denominator <base_uom>   (e.g. 1 CS = 12 EA)
CREATE TABLE material_uom (
  tenant_id    uuid NOT NULL,
  material_id  uuid NOT NULL,
  alt_uom      varchar(3) NOT NULL REFERENCES uom,
  numerator    numeric(15,3) NOT NULL CHECK (numerator > 0),
  denominator  numeric(15,3) NOT NULL DEFAULT 1 CHECK (denominator > 0),
  PRIMARY KEY (tenant_id, material_id, alt_uom),
  FOREIGN KEY (tenant_id, material_id) REFERENCES material (tenant_id, material_id) ON DELETE CASCADE
);
ALTER TABLE uom ADD COLUMN is_packaging boolean NOT NULL DEFAULT false;
INSERT INTO uom (code, name, dimension, to_base, uqc, is_packaging) VALUES
 ('CS', 'Case', 'count', 1, 'CTN', true), ('BAG', 'Bag', 'count', 1, 'BAG', true), ('DRM', 'Drum', 'count', 1, 'DRM', true);

CREATE FUNCTION trg_material_uom_check() RETURNS trigger LANGUAGE plpgsql
  SET search_path = erp, public AS $$
DECLARE b text;
BEGIN
  SELECT base_uom INTO b FROM material WHERE material_id = NEW.material_id;
  IF NEW.alt_uom = b THEN RAISE EXCEPTION 'ERP-MAT-040: % is already the base unit', b; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER material_uom_check BEFORE INSERT OR UPDATE ON material_uom
  FOR EACH ROW EXECUTE FUNCTION trg_material_uom_check();

-- quantity in one unit -> base unit: same dimension converts by factor; otherwise the material's alternative unit
CREATE FUNCTION to_base_qty(p_material uuid, p_qty numeric, p_uom text) RETURNS numeric LANGUAGE plpgsql STABLE
  SET search_path = erp, public AS $$
DECLARE m material; ub uom; uf uom; a material_uom;
BEGIN
  SELECT * INTO m FROM material WHERE material_id = p_material;
  IF p_uom = m.base_uom THEN RETURN p_qty; END IF;
  SELECT * INTO a FROM material_uom WHERE material_id = p_material AND alt_uom = p_uom;
  IF FOUND THEN RETURN p_qty * a.numerator / a.denominator; END IF;
  SELECT * INTO uf FROM uom WHERE code = p_uom;
  SELECT * INTO ub FROM uom WHERE code = m.base_uom;
  IF uf.dimension = ub.dimension AND NOT uf.is_packaging AND NOT ub.is_packaging AND uf.dimension <> 'count' THEN
    RETURN p_qty * uf.to_base / ub.to_base;
  END IF;
  RAISE EXCEPTION 'ERP-MAT-041: no conversion from % to % for material %', p_uom, m.base_uom, m.code;
END $$;

-- ------------------------------------------------------------------ plant extension (valuation per plant)
CREATE TABLE material_plant (
  tenant_id         uuid NOT NULL,
  material_id       uuid NOT NULL,
  plant_id          uuid NOT NULL,
  price_control     price_control NOT NULL,        -- copied from the type, fixed while stock exists (later phases)
  standard_price    numeric(19,4) CHECK (standard_price >= 0),   -- per price unit, INR
  moving_avg_price  numeric(19,4) NOT NULL DEFAULT 0,            -- maintained by goods movements
  price_unit        integer NOT NULL DEFAULT 1 CHECK (price_unit IN (1, 10, 100, 1000)),
  purchasing_group  varchar(3),
  mrp_type          varchar(2) NOT NULL DEFAULT 'ND' CHECK (mrp_type IN ('ND', 'PD', 'VB')),  -- none, MRP, reorder point
  reorder_point     numeric(15,3) CHECK (reorder_point >= 0),
  procurement       char(1) NOT NULL DEFAULT 'F' CHECK (procurement IN ('F', 'E', 'X')),    -- buy, make, both
  default_sloc      varchar(8),
  blocked           boolean NOT NULL DEFAULT false,
  PRIMARY KEY (tenant_id, material_id, plant_id),
  FOREIGN KEY (tenant_id, material_id) REFERENCES material (tenant_id, material_id),
  FOREIGN KEY (tenant_id, plant_id) REFERENCES plant (tenant_id, plant_id),
  CHECK (mrp_type <> 'VB' OR reorder_point IS NOT NULL)
);

CREATE FUNCTION trg_material_plant_check() RETURNS trigger LANGUAGE plpgsql
  SET search_path = erp, public AS $$
DECLARE t material_type;
BEGIN
  SELECT mt.* INTO t FROM material m JOIN material_type mt ON mt.tenant_id = m.tenant_id AND mt.code = m.material_type
   WHERE m.material_id = NEW.material_id;
  IF TG_OP = 'INSERT' THEN
    NEW.price_control := t.price_control;          -- the type decides; not chosen per plant
  ELSIF NEW.price_control <> OLD.price_control THEN
    RAISE EXCEPTION 'ERP-MAT-050: price control comes from the material type (%)', t.price_control;
  END IF;
  IF NOT t.valuated AND (coalesce(NEW.standard_price, 0) <> 0 OR NEW.moving_avg_price <> 0) THEN
    RAISE EXCEPTION 'ERP-MAT-051: % is not valuated; it carries no price', t.code;
  END IF;
  IF NEW.procurement IN ('E', 'X') AND NOT t.can_make THEN
    RAISE EXCEPTION 'ERP-MAT-052: % materials cannot be produced in-house', t.code;
  END IF;
  IF NEW.procurement IN ('F', 'X') AND NOT t.can_buy THEN
    RAISE EXCEPTION 'ERP-MAT-053: % materials cannot be bought', t.code;
  END IF;
  IF NEW.default_sloc IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM storage_location s JOIN warehouse w ON w.warehouse_id = s.warehouse_id
        WHERE w.plant_id = NEW.plant_id AND s.code = NEW.default_sloc) THEN
    RAISE EXCEPTION 'ERP-MAT-054: storage location % is not in this plant', NEW.default_sloc;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.moving_avg_price <> OLD.moving_avg_price
     AND current_setting('erp.posting', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'ERP-MAT-055: the moving average price is set by goods movements, not by hand';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER material_plant_check BEFORE INSERT OR UPDATE ON material_plant
  FOR EACH ROW EXECUTE FUNCTION trg_material_plant_check();

-- standard-price materials need a standard price before they can carry stock (checked by goods movements later);
-- this view lists what is still missing
CREATE VIEW v_material_plant_gaps WITH (security_invoker = true) AS
SELECT m.tenant_id, m.code AS material, p.code AS plant, 'standard price missing' AS gap
  FROM material_plant mp JOIN material m USING (material_id) JOIN plant p ON p.plant_id = mp.plant_id
 WHERE mp.price_control = 'S' AND coalesce(mp.standard_price, 0) = 0
   AND (SELECT valuated FROM material_type t WHERE t.tenant_id = m.tenant_id AND t.code = m.material_type);

-- ------------------------------------------------------------------ default material types per tenant
CREATE FUNCTION seed_material_types(p_tenant uuid) RETURNS void LANGUAGE sql
  SET search_path = erp, public AS $$
  INSERT INTO material_type (tenant_id, code, name, range_from, range_to, next_number, price_control, valuation_class, valuated, can_buy, can_make, can_sell) VALUES
   (p_tenant,'ZROH','Raw material',          1000000000,1099999999,1000000000,'V','3000',true, true, false,false),
   (p_tenant,'ZCON','Consumables',           1100000000,1199999999,1100000000,'V','3030',true, true, false,false),
   (p_tenant,'ZSPT','Spares and tools',      1200000000,1299999999,1200000000,'V','3040',true, true, false,false),
   (p_tenant,'ZPKG','Packing material',      1300000000,1399999999,1300000000,'V','3050',true, true, false,false),
   (p_tenant,'ZCAP','Capital goods',         1400000000,1499999999,1400000000,'V','8010',true, true, false,false),
   (p_tenant,'ZNVM','Non-valuated material', 1500000000,1599999999,1500000000,'V','3500',false,true, false,false),
   (p_tenant,'ZSRV','Service',               1600000000,1699999999,1600000000,'V','3200',true, true, false,true),
   (p_tenant,'ZCOP','Co-product',            1700000000,1799999999,1700000000,'S','8000',true, false,true, true),
   (p_tenant,'ZBYP','By-product',            1800000000,1899999999,1800000000,'V','3500',false,false,true, true),
   (p_tenant,'ZSFG','Semi-finished goods',   1900000000,1999999999,1900000000,'S','7900',true, true, true, true),
   (p_tenant,'ZFRT','Finished goods',        2000000000,2099999999,2000000000,'S','7920',true, false,true, true)
  ON CONFLICT DO NOTHING;
$$;
CREATE TRIGGER material_type_check BEFORE INSERT OR UPDATE ON material_type
  FOR EACH ROW EXECUTE FUNCTION trg_material_type_check();
CREATE FUNCTION trg_tenant_material_types() RETURNS trigger LANGUAGE plpgsql
  SET search_path = erp, public AS $$ BEGIN PERFORM seed_material_types(NEW.tenant_id); RETURN NULL; END $$;
CREATE TRIGGER tenant_material_types AFTER INSERT ON tenant FOR EACH ROW EXECUTE FUNCTION trg_tenant_material_types();
SELECT seed_material_types(tenant_id) FROM tenant;

-- ------------------------------------------------------------------ tenancy, audit, grants
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['material_type', 'material', 'material_uom', 'material_plant'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON %I
      USING (tenant_id = current_tenant()) WITH CHECK (tenant_id = current_tenant())$p$, t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %I TO erp_app', t);
  END LOOP;
END $$;
GRANT DELETE ON material_uom TO erp_app;
GRANT SELECT ON v_material_plant_gaps TO erp_app;
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON material_type FOR EACH ROW EXECUTE FUNCTION trg_audit('code');
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON material FOR EACH ROW EXECUTE FUNCTION trg_audit('code');
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON material_uom FOR EACH ROW EXECUTE FUNCTION trg_audit('alt_uom');
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON material_plant FOR EACH ROW EXECUTE FUNCTION trg_audit('plant_id');
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA erp TO erp_app;
