-- 0006  Decisions of 19 Dec 2026
--   1. Structured coding is the standard for every rollout (no free codes).
--   2. Posting periods open per account type as in SAP OB52: '+' (all) must be open, and a specific
--      account-type entry (A assets, D customers, K vendors, M materials, S GL) restricts further.
--   3. Pair-coded material group: alternating numeric and letter pairs, each a code from its own
--      table; a 2-character code is unique across the tables of a scheme, so it identifies its table.
SET search_path = erp, public;

-- ------------------------------------------------------------------ 1. structured codes always
CREATE OR REPLACE FUNCTION structured(p_tenant uuid) RETURNS boolean LANGUAGE sql IMMUTABLE
  SET search_path = erp, public AS $$ SELECT true $$;
ALTER TABLE tenant DROP COLUMN structured_codes;
ALTER TABLE legal_entity ALTER COLUMN short_code SET NOT NULL;

-- unit and product segments may share a letter (A admin / A agri commodity)
ALTER TABLE segment DROP CONSTRAINT segment_tenant_id_code_key;
ALTER TABLE segment ADD CONSTRAINT segment_kind_code_uq UNIQUE (tenant_id, kind, code);

-- ------------------------------------------------------------------ 2. periods by account type
CREATE TYPE period_account_type AS ENUM ('+', 'A', 'D', 'K', 'M', 'S');
COMMENT ON TYPE period_account_type IS '+ all, A assets, D customers, K vendors, M materials, S general ledger';
ALTER TABLE period_status ADD COLUMN account_type period_account_type NOT NULL DEFAULT '+';
ALTER TABLE period_status DROP CONSTRAINT period_status_pkey;
ALTER TABLE period_status ADD PRIMARY KEY (tenant_id, le_id, fiscal_year, period, role_group, account_type);

-- account type of a line for the period check
CREATE FUNCTION line_account_type(p_tenant uuid, p_le uuid, p_account uuid) RETURNS text LANGUAGE sql STABLE
  SET search_path = erp, public AS $$
  SELECT CASE x.recon WHEN 'customer' THEN 'D' WHEN 'vendor' THEN 'K' ELSE 'S' END
    FROM gl_account_le x WHERE x.tenant_id = p_tenant AND x.le_id = p_le AND x.account_id = p_account
$$;

DROP FUNCTION set_period(uuid, smallint, smallint, posting_role_group, boolean, text);
CREATE FUNCTION set_period(p_le uuid, p_fy smallint, p_period smallint, p_group posting_role_group,
                           p_open boolean, p_reason text DEFAULT NULL,
                           p_account_type period_account_type DEFAULT '+') RETURNS void
  LANGUAGE plpgsql SET search_path = erp, public AS $$
DECLARE ps period_status; v_user uuid := current_app_user();
BEGIN
  IF p_account_type <> '+' THEN   -- a specific entry starts as a copy of '+'
    INSERT INTO period_status (tenant_id, le_id, fiscal_year, period, role_group, account_type, is_open, ever_closed)
    SELECT tenant_id, le_id, fiscal_year, period, role_group, p_account_type, is_open, false
      FROM period_status WHERE le_id = p_le AND fiscal_year = p_fy AND period = p_period
       AND role_group = p_group AND account_type = '+'
    ON CONFLICT DO NOTHING;
  END IF;
  SELECT * INTO ps FROM period_status WHERE le_id = p_le AND fiscal_year = p_fy AND period = p_period
     AND role_group = p_group AND account_type = p_account_type FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'ERP-PER-004: no such period'; END IF;
  IF p_open AND ps.ever_closed THEN
    IF NOT user_can(v_user, p_le, 'period.reopen') THEN RAISE EXCEPTION 'ERP-PER-001: only a Super Admin (period.reopen) can reopen a closed period'; END IF;
    IF p_reason IS NULL THEN RAISE EXCEPTION 'ERP-PER-002: a reason is required to reopen'; END IF;
  ELSIF NOT user_can(v_user, p_le, 'period.manage') THEN
    RAISE EXCEPTION 'ERP-PER-003: period.manage needed';
  END IF;
  IF p_period = 0 AND p_open AND EXISTS (SELECT 1 FROM legal_entity WHERE le_id = p_le AND migration_locked) THEN
    RAISE EXCEPTION 'ERP-OB-001: migration period is locked for this LE';
  END IF;
  PERFORM set_config('erp.audit_reason', coalesce(p_reason, ''), true);
  UPDATE period_status SET is_open = p_open, ever_closed = ever_closed OR NOT p_open
   WHERE le_id = p_le AND fiscal_year = p_fy AND period = p_period AND role_group = p_group
     AND account_type = p_account_type;
  PERFORM set_config('erp.audit_reason', '', true);
END $$;

-- remove a specific account-type entry (the type then follows '+' again)
CREATE FUNCTION clear_period_entry(p_le uuid, p_fy smallint, p_period smallint, p_group posting_role_group,
                                   p_account_type period_account_type) RETURNS void
  LANGUAGE plpgsql SET search_path = erp, public AS $$
BEGIN
  IF p_account_type = '+' THEN RAISE EXCEPTION 'ERP-PER-005: the + entry cannot be removed'; END IF;
  IF NOT user_can(current_app_user(), p_le, 'period.manage') THEN RAISE EXCEPTION 'ERP-PER-003: period.manage needed'; END IF;
  DELETE FROM period_status WHERE le_id = p_le AND fiscal_year = p_fy AND period = p_period
     AND role_group = p_group AND account_type = p_account_type;
END $$;
GRANT DELETE ON period_status TO erp_app;

-- validate_journal: '+' entry, then account-type entries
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
               LEFT JOIN bp_le_role b ON b.bp_id = l.bp_id AND b.le_id = l.le_id AND b.role = l.bp_role
              WHERE l.doc_id = p_doc
                AND (a.posting_blocked OR p.blocked OR coalesce(c.blocked, false) OR coalesce(b.posting_block, false))) THEN
    RAISE EXCEPTION 'ERP-FI-025: document uses blocked master data';
  END IF;
  PERFORM set_config('erp.posting', 'off', true);
END $function$;

-- ------------------------------------------------------------------ 3. pair-coded material group
CREATE TABLE code_scheme (
  tenant_id uuid NOT NULL REFERENCES tenant,
  scheme    varchar(12) NOT NULL CHECK (scheme ~ '^[A-Z][A-Z0-9_]{1,11}$'),
  name      text NOT NULL,
  PRIMARY KEY (tenant_id, scheme)
);

CREATE TABLE code_dimension (                   -- one table per pair position
  tenant_id  uuid NOT NULL,
  scheme     varchar(12) NOT NULL,
  position   smallint NOT NULL CHECK (position BETWEEN 1 AND 8),
  name       text NOT NULL,                     -- material group, base material, packing size, packing type ...
  char_class text GENERATED ALWAYS AS (CASE WHEN position % 2 = 1 THEN 'numeric' ELSE 'letter' END) STORED,
  PRIMARY KEY (tenant_id, scheme, position),
  FOREIGN KEY (tenant_id, scheme) REFERENCES code_scheme
);

CREATE TABLE code_value (
  tenant_id uuid NOT NULL,
  scheme    varchar(12) NOT NULL,
  position  smallint NOT NULL,
  code      char(2) NOT NULL,
  name      text NOT NULL,
  active    boolean NOT NULL DEFAULT true,
  PRIMARY KEY (tenant_id, scheme, position, code),
  UNIQUE (tenant_id, scheme, code),             -- any 2-character code points to exactly one table
  FOREIGN KEY (tenant_id, scheme, position) REFERENCES code_dimension
);

CREATE FUNCTION trg_code_value_check() RETURNS trigger LANGUAGE plpgsql
  SET search_path = erp, public AS $$
BEGIN
  IF NEW.position % 2 = 1 AND NEW.code !~ '^[0-9]{2}$' THEN
    RAISE EXCEPTION 'ERP-MAT-001: position % takes a numeric pair (00-99)', NEW.position;
  END IF;
  IF NEW.position % 2 = 0 AND NEW.code !~ '^[A-Z]{2}$' THEN
    RAISE EXCEPTION 'ERP-MAT-002: position % takes a letter pair (AA-ZZ)', NEW.position;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.code <> OLD.code THEN
    RAISE EXCEPTION 'ERP-MAT-003: a code cannot be changed; deactivate it and add a new one';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER code_value_check BEFORE INSERT OR UPDATE ON code_value
  FOR EACH ROW EXECUTE FUNCTION trg_code_value_check();

-- dimensions are fixed once values exist beyond them (positions must stay contiguous from 1)
CREATE FUNCTION trg_code_dimension_check() RETURNS trigger LANGUAGE plpgsql
  SET search_path = erp, public AS $$
BEGIN
  IF NEW.position > 1 AND NOT EXISTS (SELECT 1 FROM code_dimension WHERE tenant_id = NEW.tenant_id
       AND scheme = NEW.scheme AND position = NEW.position - 1) THEN
    RAISE EXCEPTION 'ERP-MAT-004: positions must be added in order; position % is missing', NEW.position - 1;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER code_dimension_check BEFORE INSERT ON code_dimension
  FOR EACH ROW EXECUTE FUNCTION trg_code_dimension_check();

-- Split a code into its pairs and name each; raises if a pair is unknown or in the wrong place
CREATE FUNCTION decode_code(p_scheme text, p_code text)
RETURNS TABLE (pair_no smallint, dimension text, pair_code char(2), pair_name text) LANGUAGE plpgsql STABLE
  SET search_path = erp, public AS $$
DECLARE n int; i int; v code_value; d code_dimension;
BEGIN
  SELECT count(*) INTO n FROM code_dimension cd WHERE cd.tenant_id = current_tenant() AND cd.scheme = p_scheme;
  IF n = 0 THEN RAISE EXCEPTION 'ERP-MAT-005: code scheme % has no positions', p_scheme; END IF;
  IF length(p_code) <> 2 * n THEN
    RAISE EXCEPTION 'ERP-MAT-006: a % code has % characters (% pairs)', p_scheme, 2 * n, n;
  END IF;
  FOR i IN 1..n LOOP
    SELECT * INTO d FROM code_dimension cd WHERE cd.tenant_id = current_tenant() AND cd.scheme = p_scheme AND cd.position = i;
    SELECT * INTO v FROM code_value cv WHERE cv.tenant_id = current_tenant() AND cv.scheme = p_scheme
       AND cv.code = substr(p_code, 2 * i - 1, 2);
    IF NOT FOUND THEN
      RAISE EXCEPTION 'ERP-MAT-007: % is not a % code', substr(p_code, 2 * i - 1, 2), d.name;
    END IF;
    IF v.position <> i THEN
      RAISE EXCEPTION 'ERP-MAT-008: % is a % code and cannot stand in position % (%)', v.code,
        (SELECT cd.name FROM code_dimension cd WHERE cd.tenant_id = v.tenant_id AND cd.scheme = v.scheme AND cd.position = v.position), i, d.name;
    END IF;
    IF NOT v.active THEN RAISE EXCEPTION 'ERP-MAT-009: % (%) is inactive', v.code, v.name; END IF;
    pair_no := i; dimension := d.name; pair_code := v.code; pair_name := v.name;
    RETURN NEXT;
  END LOOP;
END $$;

CREATE TABLE material_group (
  mg_id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES tenant,
  code       varchar(16) NOT NULL,
  name       text NOT NULL,                      -- defaults to the pair names joined
  blocked    boolean NOT NULL DEFAULT false,
  UNIQUE (tenant_id, code), UNIQUE (tenant_id, mg_id)
);

CREATE FUNCTION trg_material_group_check() RETURNS trigger LANGUAGE plpgsql
  SET search_path = erp, public AS $$
DECLARE v_name text;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.code <> OLD.code THEN
    RAISE EXCEPTION 'ERP-MAT-010: a material group code cannot be changed';
  END IF;
  SELECT string_agg(d.pair_name, ' / ' ORDER BY d.pair_no) INTO v_name FROM decode_code('MATGRP', NEW.code) d;
  IF coalesce(NEW.name, '') = '' THEN NEW.name := v_name; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER material_group_check BEFORE INSERT OR UPDATE ON material_group
  FOR EACH ROW EXECUTE FUNCTION trg_material_group_check();

-- default scheme for every tenant: four positions, names editable
CREATE FUNCTION seed_code_schemes(p_tenant uuid) RETURNS void LANGUAGE sql
  SET search_path = erp, public AS $$
  INSERT INTO code_scheme VALUES (p_tenant, 'MATGRP', 'Material group') ON CONFLICT DO NOTHING;
  INSERT INTO code_dimension (tenant_id, scheme, position, name) VALUES
   (p_tenant, 'MATGRP', 1, 'Material group'), (p_tenant, 'MATGRP', 2, 'Base material'),
   (p_tenant, 'MATGRP', 3, 'Packing size'),   (p_tenant, 'MATGRP', 4, 'Packing type')
  ON CONFLICT DO NOTHING;
$$;
CREATE FUNCTION trg_tenant_code_schemes() RETURNS trigger LANGUAGE plpgsql
  SET search_path = erp, public AS $$ BEGIN PERFORM seed_code_schemes(NEW.tenant_id); RETURN NULL; END $$;
CREATE TRIGGER tenant_code_schemes AFTER INSERT ON tenant FOR EACH ROW EXECUTE FUNCTION trg_tenant_code_schemes();
SELECT seed_code_schemes(tenant_id) FROM tenant;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['code_scheme', 'code_dimension', 'code_value', 'material_group'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON %I
      USING (tenant_id = current_tenant()) WITH CHECK (tenant_id = current_tenant())$p$, t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %I TO erp_app', t);
  END LOOP;
END $$;
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON code_dimension FOR EACH ROW EXECUTE FUNCTION trg_audit('name');
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON code_value FOR EACH ROW EXECUTE FUNCTION trg_audit('code');
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON material_group FOR EACH ROW EXECUTE FUNCTION trg_audit('code');
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA erp TO erp_app;
