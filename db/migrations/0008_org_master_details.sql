-- 0008  Organisation masters: full details, activate / deactivate, safe delete
--   * addresses (registered, corporate, GSTIN, plant) with GST state codes, ward, taluka, district, PIN
--   * group, legal entity, business place, plant: registration, contact and address details
--   * segments = type of business; product groups = product lines (segment kind 'product'); both with a definition
--   * one profit centre per plant: profit centre = plant + segment + product group
--   * active flags; inactive objects cannot take new postings or new dependants
--   * delete only when nothing uses the object (otherwise deactivate)
SET search_path = erp, public;

-- ------------------------------------------------------------------ states and addresses
CREATE TABLE state (
  code char(2) PRIMARY KEY,            -- GST state code
  name text NOT NULL,
  abbr varchar(3) NOT NULL
);
INSERT INTO state VALUES
 ('01','Jammu and Kashmir','JK'),('02','Himachal Pradesh','HP'),('03','Punjab','PB'),('04','Chandigarh','CH'),
 ('05','Uttarakhand','UK'),('06','Haryana','HR'),('07','Delhi','DL'),('08','Rajasthan','RJ'),('09','Uttar Pradesh','UP'),
 ('10','Bihar','BR'),('11','Sikkim','SK'),('12','Arunachal Pradesh','AR'),('13','Nagaland','NL'),('14','Manipur','MN'),
 ('15','Mizoram','MZ'),('16','Tripura','TR'),('17','Meghalaya','ML'),('18','Assam','AS'),('19','West Bengal','WB'),
 ('20','Jharkhand','JH'),('21','Odisha','OD'),('22','Chhattisgarh','CG'),('23','Madhya Pradesh','MP'),('24','Gujarat','GJ'),
 ('26','Dadra and Nagar Haveli and Daman and Diu','DH'),('27','Maharashtra','MH'),('29','Karnataka','KA'),('30','Goa','GA'),
 ('31','Lakshadweep','LD'),('32','Kerala','KL'),('33','Tamil Nadu','TN'),('34','Puducherry','PY'),
 ('35','Andaman and Nicobar Islands','AN'),('36','Telangana','TS'),('37','Andhra Pradesh','AP'),('38','Ladakh','LA'),
 ('97','Other Territory','OT');
GRANT SELECT ON state TO erp_app;

CREATE TABLE address (
  address_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES tenant,
  line1      text NOT NULL CHECK (length(line1) BETWEEN 3 AND 120),
  line2      text CHECK (length(line2) <= 120),
  ward       text CHECK (length(ward) <= 60),
  taluka     text CHECK (length(taluka) <= 60),           -- taluka / tehsil / mandal
  district   text CHECK (length(district) <= 60),
  city       text CHECK (length(city) <= 60),
  state_code char(2) REFERENCES state,                     -- India
  region     text CHECK (length(region) <= 60),            -- state / province outside India
  country    char(2) NOT NULL DEFAULT 'IN' CHECK (country ~ '^[A-Z]{2}$'),
  pin        varchar(10) NOT NULL,
  UNIQUE (tenant_id, address_id),
  CHECK (country <> 'IN' OR (state_code IS NOT NULL AND pin ~ '^[1-9][0-9]{5}$')),
  CHECK (country = 'IN' OR pin ~ '^[A-Z0-9 -]{3,10}$')
);

-- ------------------------------------------------------------------ group (tenant)
ALTER TABLE tenant
  ADD COLUMN description   text CHECK (length(description) <= 300),
  ADD COLUMN address_id    uuid REFERENCES address,
  ADD COLUMN contact_name  text CHECK (length(contact_name) <= 80),
  ADD COLUMN contact_email text CHECK (contact_email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  ADD COLUMN contact_phone text CHECK (contact_phone ~ '^\+?[0-9 ()-]{7,20}$'),
  ADD COLUMN website       text CHECK (length(website) <= 120);
GRANT UPDATE (name, description, address_id, contact_name, contact_email, contact_phone, website) ON tenant TO erp_app;

-- ------------------------------------------------------------------ legal entity
CREATE TYPE entity_type AS ENUM ('company', 'llp', 'partnership', 'proprietorship', 'trust', 'society', 'other');
ALTER TABLE legal_entity
  ADD COLUMN entity_type         entity_type NOT NULL DEFAULT 'company',
  ADD COLUMN registration_no     text,                 -- CIN, LLPIN or other registration number
  ADD COLUMN tan                 varchar(10) CHECK (tan ~ '^[A-Z]{4}[0-9]{5}[A-Z]$'),
  ADD COLUMN incorporation_date  date,
  ADD COLUMN reg_address_id      uuid,
  ADD COLUMN corp_address_id     uuid,                 -- NULL = same as registered
  ADD COLUMN contact_name        text CHECK (length(contact_name) <= 80),
  ADD COLUMN contact_designation text CHECK (length(contact_designation) <= 60),
  ADD COLUMN contact_email       text CHECK (contact_email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  ADD COLUMN contact_phone       text CHECK (contact_phone ~ '^\+?[0-9 ()-]{7,20}$'),
  ADD COLUMN website             text CHECK (length(website) <= 120),
  ADD COLUMN active              boolean NOT NULL DEFAULT true,
  ADD FOREIGN KEY (tenant_id, reg_address_id) REFERENCES address (tenant_id, address_id),
  ADD FOREIGN KEY (tenant_id, corp_address_id) REFERENCES address (tenant_id, address_id);
UPDATE legal_entity SET registration_no = cin WHERE cin IS NOT NULL;
ALTER TABLE legal_entity DROP COLUMN cin;
ALTER TABLE legal_entity ADD CONSTRAINT le_registration_no_check CHECK (
  registration_no IS NULL
  OR (entity_type = 'company' AND registration_no ~ '^[LU][0-9]{5}[A-Z]{2}[0-9]{4}(PLC|PTC|FTC|GOI|SGC|NPL|GAP|GAT|FLC|ULL|ULT|OPC)[0-9]{6}$')
  OR (entity_type = 'llp' AND registration_no ~ '^[A-Z]{3}-[0-9]{4}$')
  OR (entity_type NOT IN ('company', 'llp') AND length(registration_no) BETWEEN 3 AND 40));

-- ------------------------------------------------------------------ business place and plant
ALTER TABLE business_place
  ADD COLUMN address_id uuid,
  ADD COLUMN active boolean NOT NULL DEFAULT true,
  ADD FOREIGN KEY (tenant_id, address_id) REFERENCES address (tenant_id, address_id);

ALTER TYPE plant_function ADD VALUE IF NOT EXISTS 'HOF';   -- head / corporate office
COMMENT ON TYPE plant_function IS
  'ROF refinery, COF crushing / oil factory, PPL processing plant, PKG packaging, CNF carrying & forwarding, TRD trading, ISD input service distributor, HOF head office';
ALTER TABLE plant
  ADD COLUMN address_id    uuid,
  ADD COLUMN contact_name  text CHECK (length(contact_name) <= 80),
  ADD COLUMN contact_phone text CHECK (contact_phone ~ '^\+?[0-9 ()-]{7,20}$'),
  ADD COLUMN active        boolean NOT NULL DEFAULT true,
  ADD FOREIGN KEY (tenant_id, address_id) REFERENCES address (tenant_id, address_id);

-- the GSTIN's address must lie in the GSTIN's state; a plant's address in its business place's state
CREATE FUNCTION trg_address_state_match() RETURNS trigger LANGUAGE plpgsql
  SET search_path = erp, public AS $$
DECLARE v_state char(2); v_want char(2);
BEGIN
  IF NEW.address_id IS NULL THEN RETURN NEW; END IF;
  SELECT state_code INTO v_state FROM address WHERE address_id = NEW.address_id;
  IF TG_TABLE_NAME = 'business_place' THEN v_want := substr(NEW.gstin, 1, 2);   -- state_code is generated after BEFORE triggers
  ELSE SELECT state_code INTO v_want FROM business_place WHERE bplace_id = NEW.bplace_id; END IF;
  IF v_state IS DISTINCT FROM v_want THEN
    RAISE EXCEPTION 'ERP-ORG-020: the address is in state %, but the GSTIN is registered in state %', coalesce(v_state, '-'), v_want;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER address_state_match BEFORE INSERT OR UPDATE OF address_id, gstin ON business_place
  FOR EACH ROW EXECUTE FUNCTION trg_address_state_match();
CREATE TRIGGER address_state_match BEFORE INSERT OR UPDATE OF address_id, bplace_id ON plant
  FOR EACH ROW EXECUTE FUNCTION trg_address_state_match();

-- ------------------------------------------------------------------ segments and product groups
ALTER TABLE segment
  ADD COLUMN description text CHECK (length(description) <= 300),
  ADD COLUMN active boolean NOT NULL DEFAULT true;
COMMENT ON COLUMN segment.kind IS 'unit = segment (type of business); product = product group (product line of business)';

-- ------------------------------------------------------------------ one profit centre per plant
ALTER TABLE profit_centre ALTER COLUMN plant_id SET NOT NULL, ALTER COLUMN product_segment_id SET NOT NULL;
ALTER TABLE profit_centre ADD CONSTRAINT pc_one_per_plant UNIQUE (tenant_id, plant_id);
ALTER TABLE profit_centre ADD COLUMN description text CHECK (length(description) <= 300);
-- the LE assignment of a plant profit centre is automatic, so it goes with the profit centre
ALTER TABLE profit_centre_le DROP CONSTRAINT profit_centre_le_tenant_id_pc_id_fkey;
ALTER TABLE profit_centre_le ADD CONSTRAINT profit_centre_le_tenant_id_pc_id_fkey
  FOREIGN KEY (tenant_id, pc_id) REFERENCES profit_centre (tenant_id, pc_id) ON DELETE CASCADE;

-- new dependants need active parents
CREATE FUNCTION trg_active_parents() RETURNS trigger LANGUAGE plpgsql
  SET search_path = erp, public AS $$
BEGIN
  IF TG_TABLE_NAME = 'profit_centre' THEN
    IF EXISTS (SELECT 1 FROM segment WHERE segment_id IN (NEW.segment_id, NEW.product_segment_id) AND NOT active)
       AND (TG_OP = 'INSERT' OR (NEW.segment_id, NEW.product_segment_id) IS DISTINCT FROM (OLD.segment_id, OLD.product_segment_id)) THEN
      RAISE EXCEPTION 'ERP-ORG-021: the segment or product group is inactive';
    END IF;
    IF EXISTS (SELECT 1 FROM plant WHERE plant_id = NEW.plant_id AND NOT active) AND TG_OP = 'INSERT' THEN
      RAISE EXCEPTION 'ERP-ORG-022: the plant is inactive';
    END IF;
  ELSIF TG_TABLE_NAME = 'cost_centre' AND TG_OP = 'INSERT' THEN
    IF EXISTS (SELECT 1 FROM profit_centre WHERE pc_id = NEW.pc_id AND blocked) THEN
      RAISE EXCEPTION 'ERP-ORG-023: the profit centre is inactive';
    END IF;
  ELSIF TG_TABLE_NAME = 'plant' AND TG_OP = 'INSERT' THEN
    IF EXISTS (SELECT 1 FROM business_place WHERE bplace_id = NEW.bplace_id AND NOT active)
       OR EXISTS (SELECT 1 FROM legal_entity WHERE le_id = NEW.le_id AND NOT active) THEN
      RAISE EXCEPTION 'ERP-ORG-024: the legal entity or GSTIN is inactive';
    END IF;
  ELSIF TG_TABLE_NAME = 'business_place' AND TG_OP = 'INSERT' THEN
    IF EXISTS (SELECT 1 FROM legal_entity WHERE le_id = NEW.le_id AND NOT active) THEN
      RAISE EXCEPTION 'ERP-ORG-024: the legal entity or GSTIN is inactive';
    END IF;
  ELSIF TG_TABLE_NAME = 'material_plant' AND TG_OP = 'INSERT' THEN
    IF EXISTS (SELECT 1 FROM plant WHERE plant_id = NEW.plant_id AND NOT active) THEN
      RAISE EXCEPTION 'ERP-ORG-022: the plant is inactive';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER active_parents BEFORE INSERT OR UPDATE ON profit_centre FOR EACH ROW EXECUTE FUNCTION trg_active_parents();
CREATE TRIGGER active_parents BEFORE INSERT ON cost_centre FOR EACH ROW EXECUTE FUNCTION trg_active_parents();
CREATE TRIGGER active_parents BEFORE INSERT ON plant FOR EACH ROW EXECUTE FUNCTION trg_active_parents();
CREATE TRIGGER active_parents BEFORE INSERT ON business_place FOR EACH ROW EXECUTE FUNCTION trg_active_parents();
CREATE TRIGGER active_parents BEFORE INSERT ON material_plant FOR EACH ROW EXECUTE FUNCTION trg_active_parents();

-- a profit centre's plant may change only before postings and before it has cost centres; code follows the parts
CREATE FUNCTION trg_pc_code_follow() RETURNS trigger LANGUAGE plpgsql
  SET search_path = erp, public AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.plant_id <> OLD.plant_id OR NEW.code <> OLD.code)
     AND EXISTS (SELECT 1 FROM cost_centre WHERE pc_id = NEW.pc_id) THEN
    RAISE EXCEPTION 'ERP-ORG-025: the profit centre has cost centres whose codes carry its code; delete them before changing its plant, segment or product group';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pc_code_follow BEFORE UPDATE ON profit_centre FOR EACH ROW EXECUTE FUNCTION trg_pc_code_follow();

-- ------------------------------------------------------------------ delete a legal entity with no business yet
CREATE FUNCTION delete_legal_entity(p_le uuid) RETURNS void LANGUAGE plpgsql
  SET search_path = erp, public AS $$
DECLARE v_what text;
BEGIN
  IF NOT user_can_any_le(current_app_user(), 'master.manage') THEN RAISE EXCEPTION 'ERP-ORG-026: master.manage needed'; END IF;
  SELECT string_agg(w, ', ') INTO v_what FROM (
    SELECT 'journals' AS w WHERE EXISTS (SELECT 1 FROM journal_header WHERE le_id = p_le)
    UNION ALL SELECT 'GSTINs' WHERE EXISTS (SELECT 1 FROM business_place WHERE le_id = p_le)
    UNION ALL SELECT 'cost centres' WHERE EXISTS (SELECT 1 FROM cost_centre WHERE le_id = p_le)
    UNION ALL SELECT 'opening balances' WHERE EXISTS (SELECT 1 FROM legacy_tb WHERE le_id = p_le)) x;
  IF v_what IS NOT NULL THEN
    RAISE EXCEPTION 'ERP-ORG-027: the legal entity still has %; deactivate it instead, or remove those first', v_what;
  END IF;
  DELETE FROM period_status WHERE le_id = p_le;
  DELETE FROM fiscal_period WHERE le_id = p_le;
  DELETE FROM user_le_role WHERE le_id = p_le;
  DELETE FROM gl_account_le WHERE le_id = p_le;
  DELETE FROM bp_le_role WHERE le_id = p_le;
  DELETE FROM profit_centre_le WHERE le_id = p_le;
  DELETE FROM legal_entity WHERE le_id = p_le;
END $$;

-- ------------------------------------------------------------------ postings refuse inactive LE / plant / GSTIN
CREATE FUNCTION trg_header_le_active() RETURNS trigger LANGUAGE plpgsql
  SET search_path = erp, public AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM legal_entity WHERE le_id = NEW.le_id AND NOT active) THEN
    RAISE EXCEPTION 'ERP-FI-026: the legal entity is inactive; no new journals';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER header_le_active BEFORE INSERT ON journal_header FOR EACH ROW EXECUTE FUNCTION trg_header_le_active();

-- validate_journal: inactive LE refused; inactive plant (through the profit centre) or GSTIN counts as blocked master data
CREATE OR REPLACE FUNCTION erp.validate_journal(p_doc uuid, p_role_group erp.posting_role_group)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'erp', 'public'
AS $function$
DECLARE
  h journal_header; le legal_entity; t tenant; fp fiscal_period; v_closed_types text;
  v_lines int; d_doc numeric; c_doc numeric; d_loc numeric; c_loc numeric; d_grp numeric; c_grp numeric;
  v_max_line smallint;
BEGIN
  SELECT * INTO h FROM journal_header WHERE doc_id = p_doc FOR UPDATE;
  SELECT * INTO le FROM legal_entity WHERE le_id = h.le_id;
  IF NOT le.active THEN RAISE EXCEPTION 'ERP-FI-026: legal entity % is inactive; no postings', le.code; END IF;
  SELECT * INTO t FROM tenant WHERE tenant_id = h.tenant_id;

  -- period
  IF h.doc_type = 'OB' THEN
    SELECT * INTO fp FROM fiscal_period WHERE le_id = h.le_id AND period = 0
      AND h.posting_date BETWEEN start_date AND end_date;
    IF le.migration_locked THEN RAISE EXCEPTION 'ERP-OB-001: migration period is locked for this LE'; END IF;
  ELSIF h.period IS NOT NULL AND h.period BETWEEN 13 AND 16 THEN
    SELECT * INTO fp FROM fiscal_period WHERE le_id = h.le_id AND fiscal_year = h.fiscal_year
      AND period = h.period AND h.posting_date BETWEEN start_date AND end_date;
  ELSE
    SELECT * INTO fp FROM fiscal_period WHERE le_id = h.le_id AND kind = 'normal'
      AND h.posting_date BETWEEN start_date AND end_date;
  END IF;
  IF fp IS NULL THEN RAISE EXCEPTION 'ERP-FI-020: no fiscal period for posting date %', h.posting_date; END IF;
  IF NOT EXISTS (SELECT 1 FROM period_status ps WHERE ps.le_id = h.le_id AND ps.fiscal_year = fp.fiscal_year
                   AND ps.period = fp.period AND ps.role_group = p_role_group AND ps.account_type = '+' AND ps.is_open) THEN
    RAISE EXCEPTION 'ERP-FI-021: period %/% is closed for %', fp.period, fp_label_safe(fp.fiscal_year), p_role_group;
  END IF;
  -- account-type intervals (SAP OB52 standard): '+' must be open; a specific account-type entry restricts further
  SELECT string_agg(DISTINCT x.t, ', ') INTO v_closed_types
    FROM (SELECT line_account_type(l.tenant_id, l.le_id, l.account_id) AS t FROM journal_line l WHERE l.doc_id = p_doc) x
    JOIN period_status ps ON ps.le_id = h.le_id AND ps.fiscal_year = fp.fiscal_year AND ps.period = fp.period
     AND ps.role_group = p_role_group AND ps.account_type::text = x.t AND NOT ps.is_open;
  IF v_closed_types IS NOT NULL THEN
    RAISE EXCEPTION 'ERP-FI-022: period %/% is closed for account type % (%)', fp.period, fp_label_safe(fp.fiscal_year), v_closed_types, p_role_group;
  END IF;

  -- rates
  IF h.rate_type = 'M' OR h.doc_rate IS NULL THEN
    h.doc_rate := get_rate(h.tenant_id, h.rate_type, h.doc_currency, le.local_currency, h.posting_date);
  END IF;
  h.group_rate := get_rate(h.tenant_id, 'M', le.local_currency, t.group_currency, h.posting_date);

  PERFORM set_config('erp.posting', 'on', true);
  UPDATE journal_header SET fiscal_year = fp.fiscal_year, period = fp.period,
         doc_rate = h.doc_rate, group_rate = h.group_rate WHERE doc_id = p_doc;
  UPDATE journal_line SET amount_local = round(amount_doc * h.doc_rate, 2),
                          amount_group = round(round(amount_doc * h.doc_rate, 2) * h.group_rate, 2)
   WHERE doc_id = p_doc;

  SELECT count(*),
         sum(amount_doc)   FILTER (WHERE dc = 'D'), sum(amount_doc)   FILTER (WHERE dc = 'C'),
         sum(amount_local) FILTER (WHERE dc = 'D'), sum(amount_local) FILTER (WHERE dc = 'C'),
         sum(amount_group) FILTER (WHERE dc = 'D'), sum(amount_group) FILTER (WHERE dc = 'C')
    INTO v_lines, d_doc, c_doc, d_loc, c_loc, d_grp, c_grp
    FROM journal_line WHERE doc_id = p_doc;
  IF v_lines < 2 THEN RAISE EXCEPTION 'ERP-FI-022: a journal needs at least two lines'; END IF;
  IF coalesce(d_doc,0) <> coalesce(c_doc,0) THEN
    RAISE EXCEPTION 'ERP-FI-001: debits % and credits % do not balance', d_doc, c_doc;
  END IF;

  -- rounding difference (a few paise) to the largest line
  SELECT line_no INTO v_max_line FROM journal_line WHERE doc_id = p_doc ORDER BY amount_doc DESC, line_no LIMIT 1;
  IF d_loc <> c_loc THEN
    IF abs(d_loc - c_loc) > 0.01 * v_lines THEN RAISE EXCEPTION 'ERP-FI-023: INR rounding difference too large'; END IF;
    UPDATE journal_line SET amount_local = amount_local +
           CASE WHEN dc = 'D' THEN c_loc - d_loc ELSE d_loc - c_loc END
     WHERE doc_id = p_doc AND line_no = v_max_line;
  END IF;
  SELECT sum(amount_group) FILTER (WHERE dc = 'D'), sum(amount_group) FILTER (WHERE dc = 'C')
    INTO d_grp, c_grp FROM journal_line WHERE doc_id = p_doc;
  IF d_grp <> c_grp THEN
    IF abs(d_grp - c_grp) > 0.01 * v_lines THEN RAISE EXCEPTION 'ERP-FI-024: group rounding difference too large'; END IF;
    UPDATE journal_line SET amount_group = amount_group +
           CASE WHEN dc = 'D' THEN c_grp - d_grp ELSE d_grp - c_grp END
     WHERE doc_id = p_doc AND line_no = v_max_line;
  END IF;

  -- blocked master data
  IF EXISTS (SELECT 1 FROM journal_line l
               JOIN gl_account_le a ON a.account_id = l.account_id AND a.le_id = l.le_id
               LEFT JOIN profit_centre p ON p.pc_id = l.pc_id
               LEFT JOIN cost_centre c ON c.cc_id = l.cc_id
               LEFT JOIN plant pl ON pl.plant_id = p.plant_id
               LEFT JOIN business_place bp ON bp.bplace_id = l.bplace_id
               LEFT JOIN bp_le_role b ON b.bp_id = l.bp_id AND b.le_id = l.le_id AND b.role = l.bp_role
              WHERE l.doc_id = p_doc
                AND (a.posting_blocked OR p.blocked OR coalesce(c.blocked, false) OR coalesce(b.posting_block, false)
                     OR NOT coalesce(pl.active, true) OR NOT coalesce(bp.active, true))) THEN
    RAISE EXCEPTION 'ERP-FI-025: document uses blocked master data';
  END IF;
  PERFORM set_config('erp.posting', 'off', true);
END $function$;

-- ------------------------------------------------------------------ tenancy, audit, grants
ALTER TABLE address ENABLE ROW LEVEL SECURITY;
ALTER TABLE address FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON address USING (tenant_id = current_tenant()) WITH CHECK (tenant_id = current_tenant());
GRANT SELECT, INSERT, UPDATE, DELETE ON address TO erp_app;
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON address FOR EACH ROW EXECUTE FUNCTION trg_audit('pin');
GRANT DELETE ON legal_entity, business_place, plant, segment, profit_centre, profit_centre_le, cost_centre,
               fiscal_period, period_status, user_le_role, gl_account_le, bp_le_role TO erp_app;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA erp TO erp_app;
