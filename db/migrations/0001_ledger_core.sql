-- =====================================================================
-- ERP Phase 0 "Ledger Core" schema  (v0.1, 2026-12-19)
-- Source: BRD_ERP_01 §1, §3 + FICO core addendum (decisions 19 Dec 2026)
-- PostgreSQL 16. Row-level tenancy enforced with RLS.
-- =====================================================================
BEGIN;

CREATE SCHEMA IF NOT EXISTS erp;
SET search_path = erp, public;

-- Application login (no BYPASSRLS, not owner). Owner = migration role.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'erp_app') THEN
    CREATE ROLE erp_app LOGIN;
  END IF;
END $$;
GRANT USAGE ON SCHEMA erp TO erp_app;

-- Session context helpers --------------------------------------------
CREATE FUNCTION current_tenant() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT nullif(current_setting('app.tenant_id', true), '')::uuid $$;
CREATE FUNCTION current_app_user() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT nullif(current_setting('app.user_id', true), '')::uuid $$;

-- =====================================================================
-- 1. Organisation
-- =====================================================================
CREATE TABLE currency (
  code        char(3) PRIMARY KEY,
  name        text NOT NULL,
  decimals    smallint NOT NULL DEFAULT 2
);

CREATE TABLE tenant (                       -- one customer Group
  tenant_id       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code            varchar(12) NOT NULL UNIQUE,
  name            text NOT NULL,
  group_currency  char(3) NOT NULL REFERENCES currency,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE legal_entity (
  le_id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id             uuid NOT NULL REFERENCES tenant,
  code                  varchar(8) NOT NULL,
  name                  text NOT NULL,
  cin                   varchar(21),
  pan                   char(10) NOT NULL CHECK (pan ~ '^[A-Z]{5}[0-9]{4}[A-Z]$'),
  local_currency        char(3) NOT NULL DEFAULT 'INR' REFERENCES currency,
  independent_rollout   boolean NOT NULL DEFAULT false,
  cutover_date          date,                -- day before go-live
  migration_locked      boolean NOT NULL DEFAULT false,
  retained_earnings_acct uuid,               -- FK added after gl_account
  jv_threshold_inr      numeric(19,2) NOT NULL DEFAULT 1000000,
  UNIQUE (tenant_id, code),
  UNIQUE (tenant_id, le_id)
);

CREATE TABLE business_place (               -- one GSTIN
  bplace_id   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL,
  le_id       uuid NOT NULL,
  code        varchar(8) NOT NULL,
  gstin       char(15) NOT NULL CHECK (gstin ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$'),
  state_code  char(2) GENERATED ALWAYS AS (substr(gstin,1,2)) STORED,
  name        text NOT NULL,
  FOREIGN KEY (tenant_id, le_id) REFERENCES legal_entity (tenant_id, le_id),
  UNIQUE (tenant_id, code), UNIQUE (gstin), UNIQUE (tenant_id, le_id, bplace_id)
);

CREATE TABLE plant (
  plant_id    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL,
  le_id       uuid NOT NULL,
  bplace_id   uuid NOT NULL,
  code        varchar(12) NOT NULL,
  name        text NOT NULL,
  FOREIGN KEY (tenant_id, le_id, bplace_id) REFERENCES business_place (tenant_id, le_id, bplace_id),
  UNIQUE (tenant_id, code), UNIQUE (tenant_id, plant_id)
);

CREATE TABLE warehouse (
  warehouse_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL,
  plant_id     uuid NOT NULL,
  code         varchar(16) NOT NULL,
  name         text NOT NULL,
  address      text,
  FOREIGN KEY (tenant_id, plant_id) REFERENCES plant (tenant_id, plant_id),
  UNIQUE (tenant_id, code), UNIQUE (tenant_id, warehouse_id)
);

CREATE TABLE storage_location (
  sloc_id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL,
  warehouse_id uuid NOT NULL,
  code         varchar(8) NOT NULL,
  name         text NOT NULL,
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES warehouse (tenant_id, warehouse_id),
  UNIQUE (tenant_id, warehouse_id, code)
);

CREATE TABLE segment (
  segment_id  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenant,
  code        varchar(8) NOT NULL,
  name        text NOT NULL,
  UNIQUE (tenant_id, code), UNIQUE (tenant_id, segment_id)
);

CREATE TABLE profit_centre (
  pc_id       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL,
  segment_id  uuid NOT NULL,
  code        varchar(8) NOT NULL,
  name        text NOT NULL,
  blocked     boolean NOT NULL DEFAULT false,
  FOREIGN KEY (tenant_id, segment_id) REFERENCES segment (tenant_id, segment_id),
  UNIQUE (tenant_id, code), UNIQUE (tenant_id, pc_id)
);

CREATE TABLE profit_centre_le (             -- PC usable in LE
  tenant_id uuid NOT NULL,
  pc_id     uuid NOT NULL,
  le_id     uuid NOT NULL,
  PRIMARY KEY (tenant_id, pc_id, le_id),
  FOREIGN KEY (tenant_id, pc_id) REFERENCES profit_centre (tenant_id, pc_id),
  FOREIGN KEY (tenant_id, le_id) REFERENCES legal_entity (tenant_id, le_id)
);

CREATE TABLE cost_centre (
  cc_id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL,
  le_id      uuid NOT NULL,
  pc_id      uuid NOT NULL,
  code       varchar(10) NOT NULL,
  name       text NOT NULL,
  blocked    boolean NOT NULL DEFAULT false,
  FOREIGN KEY (tenant_id, le_id) REFERENCES legal_entity (tenant_id, le_id),
  FOREIGN KEY (tenant_id, pc_id, le_id) REFERENCES profit_centre_le (tenant_id, pc_id, le_id),
  UNIQUE (tenant_id, le_id, code), UNIQUE (tenant_id, le_id, cc_id)
);

-- =====================================================================
-- 2. Users and roles
-- =====================================================================
CREATE TYPE posting_role_group AS ENUM ('operations', 'finance', 'close');
CREATE TYPE app_role AS ENUM ('viewer', 'accountant', 'approver', 'senior_approver',
                              'finance_controller', 'super_admin');

CREATE TABLE app_user (
  user_id    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES tenant,
  email        text NOT NULL,
  display_name text NOT NULL,
  mfa_required boolean NOT NULL DEFAULT false,
  active       boolean NOT NULL DEFAULT true,
  UNIQUE (tenant_id, user_id)
);
CREATE UNIQUE INDEX app_user_email ON app_user (tenant_id, lower(email));

CREATE TABLE user_le_role (                 -- authorisation per LE
  tenant_id  uuid NOT NULL,
  user_id    uuid NOT NULL,
  le_id      uuid NOT NULL,
  role       app_role NOT NULL,
  PRIMARY KEY (tenant_id, user_id, le_id, role),
  FOREIGN KEY (tenant_id, user_id) REFERENCES app_user (tenant_id, user_id),
  FOREIGN KEY (tenant_id, le_id) REFERENCES legal_entity (tenant_id, le_id)
);

-- Which posting role group each app role posts under
CREATE FUNCTION role_posting_group(r app_role) RETURNS posting_role_group
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE r WHEN 'finance_controller' THEN 'close'::posting_role_group
                WHEN 'super_admin'        THEN 'close'
                ELSE 'finance' END $$;

-- =====================================================================
-- 3. Fiscal calendar and periods
-- =====================================================================
CREATE TYPE period_kind AS ENUM ('migration', 'normal', 'special');

CREATE TABLE fiscal_period (
  tenant_id   uuid NOT NULL,
  le_id       uuid NOT NULL,
  fiscal_year smallint NOT NULL,             -- 2026 = FY 2026-27
  period      smallint NOT NULL CHECK (period BETWEEN 0 AND 16),  -- 0 = migration
  kind        period_kind NOT NULL,
  start_date  date NOT NULL,
  end_date    date NOT NULL CHECK (end_date >= start_date),
  PRIMARY KEY (tenant_id, le_id, fiscal_year, period),
  FOREIGN KEY (tenant_id, le_id) REFERENCES legal_entity (tenant_id, le_id),
  CHECK ((period = 0) = (kind = 'migration')),
  CHECK ((period BETWEEN 13 AND 16) = (kind = 'special'))
);

CREATE TABLE period_status (
  tenant_id   uuid NOT NULL,
  le_id       uuid NOT NULL,
  fiscal_year smallint NOT NULL,
  period      smallint NOT NULL,
  role_group  posting_role_group NOT NULL,
  is_open     boolean NOT NULL DEFAULT false,
  ever_closed boolean NOT NULL DEFAULT false,
  PRIMARY KEY (tenant_id, le_id, fiscal_year, period, role_group),
  FOREIGN KEY (tenant_id, le_id, fiscal_year, period) REFERENCES fiscal_period
);

-- Create the 16 periods of an April-March year
CREATE FUNCTION create_fiscal_year(p_tenant uuid, p_le uuid, p_fy smallint)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE m int; s date;
BEGIN
  FOR m IN 1..12 LOOP
    s := make_date(p_fy, 4, 1) + make_interval(months => m - 1);
    INSERT INTO fiscal_period VALUES (p_tenant, p_le, p_fy, m, 'normal',
           s, (s + interval '1 month' - interval '1 day')::date);
  END LOOP;
  FOR m IN 13..16 LOOP
    INSERT INTO fiscal_period VALUES (p_tenant, p_le, p_fy, m, 'special',
           make_date(p_fy + 1, 3, 31), make_date(p_fy + 1, 3, 31));
  END LOOP;
  INSERT INTO period_status (tenant_id, le_id, fiscal_year, period, role_group)
  SELECT p_tenant, p_le, p_fy, p.period, g
  FROM fiscal_period p CROSS JOIN unnest(enum_range(NULL::posting_role_group)) g
  WHERE p.tenant_id = p_tenant AND p.le_id = p_le AND p.fiscal_year = p_fy;
END $$;

-- =====================================================================
-- 4. Exchange rates
-- =====================================================================
CREATE TABLE exchange_rate (
  tenant_id     uuid NOT NULL REFERENCES tenant,
  rate_type     char(1) NOT NULL CHECK (rate_type IN ('M', 'S')),
  from_currency char(3) NOT NULL REFERENCES currency,
  to_currency   char(3) NOT NULL REFERENCES currency,
  valid_from    date NOT NULL,
  rate          numeric(15,6) NOT NULL CHECK (rate > 0),
  frozen        boolean NOT NULL DEFAULT false,
  PRIMARY KEY (tenant_id, rate_type, from_currency, to_currency, valid_from)
);

CREATE FUNCTION get_rate(p_tenant uuid, p_type char, p_from char, p_to char, p_date date)
RETURNS numeric LANGUAGE plpgsql STABLE AS $$
DECLARE r numeric;
BEGIN
  IF p_from = p_to THEN RETURN 1; END IF;
  SELECT rate INTO r FROM exchange_rate
   WHERE tenant_id = p_tenant AND rate_type = p_type AND from_currency = p_from
     AND to_currency = p_to AND valid_from <= p_date
   ORDER BY valid_from DESC LIMIT 1;
  IF r IS NULL THEN
    RAISE EXCEPTION 'ERP-FX-001: no % rate % to % on %', p_type, p_from, p_to, p_date;
  END IF;
  RETURN r;
END $$;

-- =====================================================================
-- 5. Chart of accounts
-- =====================================================================
CREATE TYPE account_type AS ENUM ('asset', 'liability', 'equity', 'income', 'expense');
CREATE TYPE recon_type   AS ENUM ('none', 'customer', 'vendor');

CREATE TABLE gl_account (
  account_id   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenant,
  code         varchar(10) NOT NULL,
  name         text NOT NULL,
  acct_type    account_type NOT NULL,
  is_pnl       boolean GENERATED ALWAYS AS (acct_type IN ('income', 'expense')) STORED,
  UNIQUE (tenant_id, code), UNIQUE (tenant_id, account_id)
);

CREATE TABLE gl_account_le (                -- LE extension
  tenant_id       uuid NOT NULL,
  account_id      uuid NOT NULL,
  le_id           uuid NOT NULL,
  recon           recon_type NOT NULL DEFAULT 'none',
  open_item_mgmt  boolean NOT NULL DEFAULT false,
  posting_blocked boolean NOT NULL DEFAULT false,
  is_ob_clearing  boolean NOT NULL DEFAULT false,
  PRIMARY KEY (tenant_id, account_id, le_id),
  FOREIGN KEY (tenant_id, account_id) REFERENCES gl_account (tenant_id, account_id),
  FOREIGN KEY (tenant_id, le_id) REFERENCES legal_entity (tenant_id, le_id)
);
CREATE UNIQUE INDEX one_ob_clearing_per_le ON gl_account_le (tenant_id, le_id) WHERE is_ob_clearing;

ALTER TABLE legal_entity ADD FOREIGN KEY (tenant_id, retained_earnings_acct)
  REFERENCES gl_account (tenant_id, account_id);

-- =====================================================================
-- 6. Business Partner
-- =====================================================================
CREATE TYPE bp_role AS ENUM ('customer', 'vendor');

CREATE TABLE business_partner (
  bp_id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenant,
  code         varchar(12) NOT NULL,
  name         text NOT NULL,
  pan          char(10) CHECK (pan ~ '^[A-Z]{5}[0-9]{4}[A-Z]$'),
  udyam_no     varchar(19),
  msme_category text CHECK (msme_category IN ('micro', 'small', 'medium')),
  address      jsonb,
  UNIQUE (tenant_id, code), UNIQUE (tenant_id, bp_id)
);

CREATE TABLE bp_gstin (
  tenant_id  uuid NOT NULL,
  bp_id      uuid NOT NULL,
  gstin      char(15) NOT NULL CHECK (gstin ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$'),
  PRIMARY KEY (tenant_id, bp_id, gstin),
  FOREIGN KEY (tenant_id, bp_id) REFERENCES business_partner (tenant_id, bp_id)
);

CREATE TABLE bp_le_role (                   -- LE extension per role
  tenant_id      uuid NOT NULL,
  bp_id          uuid NOT NULL,
  le_id          uuid NOT NULL,
  role           bp_role NOT NULL,
  recon_account  uuid NOT NULL,
  payment_terms  varchar(8) NOT NULL,
  credit_limit   numeric(19,2) CHECK (credit_limit IS NULL OR role = 'customer'),
  posting_block  boolean NOT NULL DEFAULT false,
  PRIMARY KEY (tenant_id, bp_id, le_id, role),
  FOREIGN KEY (tenant_id, bp_id) REFERENCES business_partner (tenant_id, bp_id),
  FOREIGN KEY (tenant_id, recon_account, le_id) REFERENCES gl_account_le (tenant_id, account_id, le_id)
);

-- GSTIN PAN must match owning LE / BP PAN
CREATE FUNCTION trg_gstin_pan() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE p char(10);
BEGIN
  IF TG_TABLE_NAME = 'business_place' THEN
    SELECT pan INTO p FROM legal_entity WHERE le_id = NEW.le_id;
  ELSE
    SELECT pan INTO p FROM business_partner WHERE bp_id = NEW.bp_id;
  END IF;
  IF p IS NOT NULL AND substr(NEW.gstin, 3, 10) <> p THEN
    RAISE EXCEPTION 'ERP-ORG-001: GSTIN % does not carry PAN %', NEW.gstin, p;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER gstin_pan BEFORE INSERT OR UPDATE ON business_place
  FOR EACH ROW EXECUTE FUNCTION trg_gstin_pan();
CREATE TRIGGER gstin_pan BEFORE INSERT OR UPDATE ON bp_gstin
  FOR EACH ROW EXECUTE FUNCTION trg_gstin_pan();

-- Recon account on a BP extension must match the role
CREATE FUNCTION trg_bp_recon() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM gl_account_le
                 WHERE tenant_id = NEW.tenant_id AND account_id = NEW.recon_account
                   AND le_id = NEW.le_id AND recon::text = NEW.role::text) THEN
    RAISE EXCEPTION 'ERP-BP-001: account is not a % reconciliation account in this LE', NEW.role;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER bp_recon BEFORE INSERT OR UPDATE ON bp_le_role
  FOR EACH ROW EXECUTE FUNCTION trg_bp_recon();

-- =====================================================================
-- 7. Number series
-- =====================================================================
CREATE TYPE series_scope AS ENUM ('le', 'standard', 'gstin');

CREATE TABLE number_series (
  tenant_id    uuid NOT NULL REFERENCES tenant,
  scope        series_scope NOT NULL,
  scope_id     uuid NOT NULL,                -- le_id, tenant_id (standard) or bplace_id
  fiscal_year  smallint NOT NULL,
  doc_type     varchar(4) NOT NULL,
  pattern      text NOT NULL,               -- tokens {T} {LE} {ST} {FY} {FYS} {SEQ6} {SEQ5}
  next_value   bigint NOT NULL DEFAULT 1 CHECK (next_value > 0),
  PRIMARY KEY (tenant_id, scope, scope_id, fiscal_year, doc_type)
);

CREATE FUNCTION fy_label(fy smallint) RETURNS text LANGUAGE sql IMMUTABLE AS
$$ SELECT fy || '-' || lpad(((fy + 1) % 100)::text, 2, '0') $$;

-- Gap-free: called inside the posting transaction; the row lock serialises.
CREATE FUNCTION next_doc_number(p_tenant uuid, p_le uuid, p_fy smallint, p_type varchar)
RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  le legal_entity; s number_series; v_scope series_scope; v_scope_id uuid; n text;
BEGIN
  SELECT * INTO le FROM legal_entity WHERE le_id = p_le AND tenant_id = p_tenant;
  IF le.independent_rollout THEN v_scope := 'standard'; v_scope_id := p_tenant;
  ELSE v_scope := 'le'; v_scope_id := p_le; END IF;

  INSERT INTO number_series (tenant_id, scope, scope_id, fiscal_year, doc_type, pattern)
  VALUES (p_tenant, v_scope, v_scope_id, p_fy, p_type,
          CASE v_scope WHEN 'standard' THEN '{T}/{FY}/{SEQ6}' ELSE '{T}/{LE}/{FY}/{SEQ6}' END)
  ON CONFLICT DO NOTHING;

  SELECT * INTO s FROM number_series
   WHERE tenant_id = p_tenant AND scope = v_scope AND scope_id = v_scope_id
     AND fiscal_year = p_fy AND doc_type = p_type
   FOR UPDATE;

  n := replace(replace(replace(replace(replace(s.pattern,
         '{T}', p_type), '{LE}', le.code), '{FY}', fy_label(p_fy)),
         '{SEQ6}', lpad(s.next_value::text, 6, '0')), '{SEQ5}', lpad(s.next_value::text, 5, '0'));

  UPDATE number_series SET next_value = next_value + 1
   WHERE tenant_id = s.tenant_id AND scope = s.scope AND scope_id = s.scope_id
     AND fiscal_year = s.fiscal_year AND doc_type = s.doc_type;
  RETURN n;
END $$;

-- =====================================================================
-- 8. Journal documents
-- =====================================================================
CREATE TYPE doc_status AS ENUM ('draft', 'submitted', 'rejected', 'posted', 'discarded');
CREATE TYPE doc_source AS ENUM ('manual', 'opening_balance', 'reversal', 'module');

CREATE TABLE doc_type (
  code        varchar(4) PRIMARY KEY,
  name        text NOT NULL,
  needs_approval boolean NOT NULL,
  source      doc_source NOT NULL
);

CREATE TABLE journal_header (
  doc_id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL,
  le_id          uuid NOT NULL,
  doc_type       varchar(4) NOT NULL REFERENCES doc_type,
  draft_ref      bigint GENERATED ALWAYS AS IDENTITY,
  doc_number     text,
  doc_date       date NOT NULL,
  posting_date   date NOT NULL,
  fiscal_year    smallint,
  period         smallint,
  doc_currency   char(3) NOT NULL REFERENCES currency,
  rate_type      char(1) NOT NULL DEFAULT 'M' CHECK (rate_type IN ('M', 'S')),
  doc_rate       numeric(15,6),              -- doc -> INR; set on submit unless spot
  group_rate     numeric(15,6),              -- INR -> group; set on submit
  reference      varchar(35),
  header_text    text,
  status         doc_status NOT NULL DEFAULT 'draft',
  created_by     uuid NOT NULL,
  submitted_by   uuid,
  approved_by    uuid,
  approval_note  text,
  posted_at      timestamptz,
  reverses_doc   uuid REFERENCES journal_header,
  reversed_by    uuid REFERENCES journal_header,
  created_at     timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, le_id) REFERENCES legal_entity (tenant_id, le_id),
  UNIQUE (tenant_id, le_id, doc_number),
  UNIQUE (tenant_id, doc_id),
  CHECK (status <> 'posted' OR (doc_number IS NOT NULL AND fiscal_year IS NOT NULL)),
  CHECK (approved_by IS NULL OR approved_by <> created_by)
);
CREATE UNIQUE INDEX reversed_once ON journal_header (reverses_doc) WHERE reverses_doc IS NOT NULL;

CREATE TABLE journal_line (
  tenant_id     uuid NOT NULL,
  doc_id        uuid NOT NULL,
  line_no       smallint NOT NULL CHECK (line_no > 0),
  le_id         uuid NOT NULL,
  account_id    uuid NOT NULL,
  dc            char(1) NOT NULL CHECK (dc IN ('D', 'C')),
  amount_doc    numeric(19,2) NOT NULL CHECK (amount_doc > 0),
  amount_local  numeric(19,2) CHECK (amount_local >= 0),
  amount_group  numeric(19,2) CHECK (amount_group >= 0),
  bplace_id     uuid NOT NULL,
  pc_id         uuid NOT NULL,
  segment_id    uuid,                        -- derived
  cc_id         uuid,
  bp_id         uuid,
  bp_role       bp_role,
  due_date      date,
  line_text     text,
  PRIMARY KEY (tenant_id, doc_id, line_no),
  FOREIGN KEY (tenant_id, doc_id) REFERENCES journal_header (tenant_id, doc_id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, account_id, le_id) REFERENCES gl_account_le (tenant_id, account_id, le_id),
  FOREIGN KEY (tenant_id, le_id, bplace_id) REFERENCES business_place (tenant_id, le_id, bplace_id),
  FOREIGN KEY (tenant_id, pc_id, le_id) REFERENCES profit_centre_le (tenant_id, pc_id, le_id),
  FOREIGN KEY (tenant_id, le_id, cc_id) REFERENCES cost_centre (tenant_id, le_id, cc_id),
  FOREIGN KEY (tenant_id, bp_id, le_id, bp_role) REFERENCES bp_le_role (tenant_id, bp_id, le_id, role),
  CHECK ((bp_id IS NULL) = (bp_role IS NULL)),
  CHECK (bp_id IS NULL OR due_date IS NOT NULL)
);
CREATE INDEX jl_account ON journal_line (tenant_id, le_id, account_id);
CREATE INDEX jl_bp ON journal_line (tenant_id, le_id, bp_id) WHERE bp_id IS NOT NULL;

-- Line checks (dimension rules, derived segment, header LE)
CREATE FUNCTION trg_line_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE h journal_header; a gl_account; ale gl_account_le; v_cc_pc uuid;
BEGIN
  SELECT * INTO h FROM journal_header WHERE doc_id = NEW.doc_id;
  IF h.status NOT IN ('draft', 'rejected') AND current_setting('erp.posting', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'ERP-FI-010: lines can change only on a draft or rejected document';
  END IF;
  IF NEW.le_id <> h.le_id THEN
    RAISE EXCEPTION 'ERP-FI-002: line LE differs from header LE (cross-LE posting not allowed)';
  END IF;
  SELECT * INTO a FROM gl_account WHERE account_id = NEW.account_id;
  SELECT * INTO ale FROM gl_account_le
    WHERE tenant_id = NEW.tenant_id AND account_id = NEW.account_id AND le_id = NEW.le_id;
  IF a.is_pnl AND NEW.cc_id IS NULL THEN
    RAISE EXCEPTION 'ERP-FI-003: cost centre required on P&L account %', a.code;
  END IF;
  IF NOT a.is_pnl AND NEW.cc_id IS NOT NULL THEN
    RAISE EXCEPTION 'ERP-FI-004: cost centre not allowed on balance sheet account %', a.code;
  END IF;
  IF ale.recon <> 'none' AND (NEW.bp_id IS NULL OR NEW.bp_role::text <> ale.recon::text) THEN
    RAISE EXCEPTION 'ERP-FI-005: % is a reconciliation account; post it through a % line', a.code, ale.recon;
  END IF;
  IF ale.recon = 'none' AND NEW.bp_id IS NOT NULL THEN
    RAISE EXCEPTION 'ERP-FI-006: business partner allowed only on reconciliation accounts';
  END IF;
  IF NEW.bp_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM bp_le_role WHERE tenant_id = NEW.tenant_id AND bp_id = NEW.bp_id
         AND le_id = NEW.le_id AND role = NEW.bp_role AND recon_account = NEW.account_id) THEN
    RAISE EXCEPTION 'ERP-FI-007: account differs from the partner''s reconciliation account';
  END IF;
  IF NEW.cc_id IS NOT NULL THEN
    SELECT pc_id INTO v_cc_pc FROM cost_centre WHERE cc_id = NEW.cc_id;
    IF v_cc_pc <> NEW.pc_id THEN
      RAISE EXCEPTION 'ERP-FI-008: cost centre belongs to a different profit centre';
    END IF;
  END IF;
  SELECT segment_id INTO NEW.segment_id FROM profit_centre WHERE pc_id = NEW.pc_id;
  RETURN NEW;
END $$;
CREATE TRIGGER line_check BEFORE INSERT OR UPDATE ON journal_line
  FOR EACH ROW EXECUTE FUNCTION trg_line_check();

-- Posted documents are immutable (only the reversal link may be set once)
CREATE FUNCTION trg_header_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status IN ('posted', 'submitted') THEN
      RAISE EXCEPTION 'ERP-FI-011: a % document cannot be deleted', OLD.status;
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.status = 'posted' THEN
    IF (to_jsonb(NEW) - 'reversed_by') = (to_jsonb(OLD) - 'reversed_by')
       AND OLD.reversed_by IS NULL AND NEW.reversed_by IS NOT NULL THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'ERP-FI-012: posted document % cannot be changed; reverse it', OLD.doc_number;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER header_immutable BEFORE UPDATE OR DELETE ON journal_header
  FOR EACH ROW EXECUTE FUNCTION trg_header_immutable();

CREATE FUNCTION trg_line_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE st doc_status;
BEGIN
  SELECT status INTO st FROM journal_header WHERE doc_id = OLD.doc_id;
  IF st IN ('posted', 'submitted') AND current_setting('erp.posting', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'ERP-FI-012: lines of a % document cannot be changed', st;
  END IF;
  RETURN COALESCE(NEW, OLD);
END $$;
CREATE TRIGGER a_line_immutable BEFORE UPDATE OR DELETE ON journal_line
  FOR EACH ROW EXECUTE FUNCTION trg_line_immutable();

-- =====================================================================
-- 9. Posting workflow (functions called by the application)
-- =====================================================================
CREATE FUNCTION user_has_role(p_user uuid, p_le uuid, p_roles app_role[]) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM user_le_role WHERE user_id = p_user AND le_id = p_le AND role = ANY (p_roles)) $$;

-- Validates a document and fills period, rates and converted amounts.
CREATE FUNCTION validate_journal(p_doc uuid, p_role_group posting_role_group) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  h journal_header; le legal_entity; t tenant; fp fiscal_period;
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
                   AND ps.period = fp.period AND ps.role_group = p_role_group AND ps.is_open) THEN
    RAISE EXCEPTION 'ERP-FI-021: period %/% is closed for %', fp.period, fp_label_safe(fp.fiscal_year), p_role_group;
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
END $$;

CREATE FUNCTION fp_label_safe(fy smallint) RETURNS text LANGUAGE sql IMMUTABLE AS
$$ SELECT CASE WHEN fy IS NULL THEN '?' ELSE fy_label(fy) END $$;

CREATE FUNCTION journal_total_inr(p_doc uuid) RETURNS numeric LANGUAGE sql STABLE AS
$$ SELECT coalesce(sum(amount_local), 0) FROM journal_line WHERE doc_id = p_doc AND dc = 'D' $$;

-- Internal: assign number and post
CREATE FUNCTION post_internal(p_doc uuid, p_approver uuid) RETURNS text LANGUAGE plpgsql AS $$
DECLARE h journal_header; n text;
BEGIN
  SELECT * INTO h FROM journal_header WHERE doc_id = p_doc;
  n := next_doc_number(h.tenant_id, h.le_id, h.fiscal_year, h.doc_type);
  UPDATE journal_header SET status = 'posted', doc_number = n, approved_by = p_approver,
         posted_at = now() WHERE doc_id = p_doc;
  RETURN n;
END $$;

-- Maker submits (JV/OB) -- checks run now
CREATE FUNCTION submit_journal(p_doc uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE h journal_header; v_user uuid := current_app_user();
BEGIN
  SELECT * INTO h FROM journal_header WHERE doc_id = p_doc FOR UPDATE;
  IF h.status NOT IN ('draft', 'rejected') THEN RAISE EXCEPTION 'ERP-WF-001: only a draft can be submitted'; END IF;
  IF NOT user_has_role(v_user, h.le_id, ARRAY['accountant','approver','senior_approver','finance_controller']::app_role[]) THEN
    RAISE EXCEPTION 'ERP-WF-002: user may not post in this LE';
  END IF;
  PERFORM validate_journal(p_doc, CASE WHEN h.doc_type = 'OB' THEN 'close'::posting_role_group ELSE 'finance' END);
  UPDATE journal_header SET status = 'submitted', submitted_by = v_user WHERE doc_id = p_doc;
END $$;

-- Checker approves: different user, role by threshold, checks again, posts
CREATE FUNCTION approve_journal(p_doc uuid, p_note text DEFAULT NULL) RETURNS text LANGUAGE plpgsql AS $$
DECLARE h journal_header; le legal_entity; v_user uuid := current_app_user(); v_total numeric; n text;
BEGIN
  SELECT * INTO h FROM journal_header WHERE doc_id = p_doc FOR UPDATE;
  SELECT * INTO le FROM legal_entity WHERE le_id = h.le_id;
  IF h.status <> 'submitted' THEN RAISE EXCEPTION 'ERP-WF-003: only a submitted journal can be approved'; END IF;
  IF v_user = h.created_by OR v_user = h.submitted_by THEN
    RAISE EXCEPTION 'ERP-WF-004: maker cannot approve own journal';
  END IF;
  v_total := journal_total_inr(p_doc);
  IF v_total > le.jv_threshold_inr THEN
    IF NOT user_has_role(v_user, h.le_id, ARRAY['senior_approver']::app_role[]) THEN
      RAISE EXCEPTION 'ERP-WF-005: journal of INR % is above threshold; Senior Approver needed', v_total;
    END IF;
  ELSIF NOT user_has_role(v_user, h.le_id, ARRAY['approver','senior_approver']::app_role[]) THEN
    RAISE EXCEPTION 'ERP-WF-006: Approver role needed';
  END IF;
  PERFORM validate_journal(p_doc, CASE WHEN h.doc_type = 'OB' THEN 'close'::posting_role_group ELSE 'finance' END);
  UPDATE journal_header SET approval_note = p_note WHERE doc_id = p_doc;
  n := post_internal(p_doc, v_user);
  RETURN n;
END $$;

CREATE FUNCTION reject_journal(p_doc uuid, p_note text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE h journal_header; v_user uuid := current_app_user();
BEGIN
  SELECT * INTO h FROM journal_header WHERE doc_id = p_doc FOR UPDATE;
  IF h.status <> 'submitted' THEN RAISE EXCEPTION 'ERP-WF-003: only a submitted journal can be rejected'; END IF;
  IF v_user = h.created_by THEN RAISE EXCEPTION 'ERP-WF-004: maker cannot reject own journal'; END IF;
  UPDATE journal_header SET status = 'rejected', approval_note = p_note WHERE doc_id = p_doc;
END $$;

-- Reversal: mirror lines, swap D/C, post in an open period (no approval step)
CREATE FUNCTION reverse_journal(p_doc uuid, p_posting_date date DEFAULT current_date, p_text text DEFAULT NULL)
RETURNS text LANGUAGE plpgsql AS $$
DECLARE h journal_header; v_user uuid := current_app_user(); r uuid; n text;
BEGIN
  SELECT * INTO h FROM journal_header WHERE doc_id = p_doc FOR UPDATE;
  IF h.status <> 'posted' THEN RAISE EXCEPTION 'ERP-FI-030: only a posted document can be reversed'; END IF;
  IF h.reversed_by IS NOT NULL THEN RAISE EXCEPTION 'ERP-FI-031: document already reversed'; END IF;
  IF h.doc_type = 'RV' THEN RAISE EXCEPTION 'ERP-FI-032: a reversal cannot be reversed; post a new journal'; END IF;
  IF h.doc_type = 'OB' THEN RAISE EXCEPTION 'ERP-FI-033: opening balances are corrected in the migration period'; END IF;
  IF NOT user_has_role(v_user, h.le_id, ARRAY['approver','senior_approver','finance_controller']::app_role[]) THEN
    RAISE EXCEPTION 'ERP-WF-007: reversal needs Approver or above';
  END IF;

  INSERT INTO journal_header (tenant_id, le_id, doc_type, doc_date, posting_date, doc_currency,
                              rate_type, doc_rate, reference, header_text, created_by, reverses_doc)
  VALUES (h.tenant_id, h.le_id, 'RV', p_posting_date, p_posting_date, h.doc_currency,
          'S', h.doc_rate, h.doc_number, coalesce(p_text, 'Reversal of ' || h.doc_number), v_user, p_doc)
  RETURNING doc_id INTO r;
  INSERT INTO journal_line (tenant_id, doc_id, line_no, le_id, account_id, dc, amount_doc,
                            bplace_id, pc_id, cc_id, bp_id, bp_role, due_date, line_text)
  SELECT tenant_id, r, line_no, le_id, account_id, CASE dc WHEN 'D' THEN 'C' ELSE 'D' END, amount_doc,
         bplace_id, pc_id, cc_id, bp_id, bp_role, due_date, line_text
    FROM journal_line WHERE doc_id = p_doc;

  PERFORM validate_journal(r, 'finance');
  -- keep original INR/group amounts so the reversal nets to exactly zero
  PERFORM set_config('erp.posting', 'on', true);
  UPDATE journal_line rl SET amount_local = ol.amount_local, amount_group = ol.amount_group
    FROM journal_line ol WHERE rl.doc_id = r AND ol.doc_id = p_doc AND ol.line_no = rl.line_no;
  PERFORM set_config('erp.posting', 'off', true);
  n := post_internal(r, NULL);                 -- no approval step for RV
  UPDATE journal_header SET reversed_by = r WHERE doc_id = p_doc;
  RETURN n;
END $$;

-- Period control (Super Admin reopens, Finance Controller closes)
CREATE FUNCTION set_period(p_le uuid, p_fy smallint, p_period smallint, p_group posting_role_group,
                           p_open boolean, p_reason text DEFAULT NULL) RETURNS void LANGUAGE plpgsql AS $$
DECLARE ps period_status; v_user uuid := current_app_user();
BEGIN
  SELECT * INTO ps FROM period_status WHERE le_id = p_le AND fiscal_year = p_fy AND period = p_period
     AND role_group = p_group FOR UPDATE;
  IF p_open AND ps.ever_closed THEN
    IF NOT user_has_role(v_user, p_le, ARRAY['super_admin']::app_role[]) THEN
      RAISE EXCEPTION 'ERP-PER-001: only a Super Admin can reopen a closed period';
    END IF;
    IF p_reason IS NULL THEN RAISE EXCEPTION 'ERP-PER-002: a reason is required to reopen'; END IF;
  ELSIF NOT user_has_role(v_user, p_le, ARRAY['finance_controller','super_admin']::app_role[]) THEN
    RAISE EXCEPTION 'ERP-PER-003: Finance Controller needed';
  END IF;
  IF p_period = 0 AND p_open AND EXISTS (SELECT 1 FROM legal_entity WHERE le_id = p_le AND migration_locked) THEN
    RAISE EXCEPTION 'ERP-OB-001: migration period is locked for this LE';
  END IF;
  PERFORM set_config('erp.audit_reason', coalesce(p_reason, ''), true);
  UPDATE period_status SET is_open = p_open, ever_closed = ever_closed OR NOT p_open
   WHERE le_id = p_le AND fiscal_year = p_fy AND period = p_period AND role_group = p_group;
  PERFORM set_config('erp.audit_reason', '', true);
END $$;

-- =====================================================================
-- 10. Reporting views
-- =====================================================================
CREATE VIEW v_trial_balance WITH (security_invoker = true) AS
SELECT l.tenant_id, l.le_id, h.fiscal_year, a.code AS account_code, a.name AS account_name, a.acct_type,
       sum(CASE l.dc WHEN 'D' THEN l.amount_local ELSE 0 END) AS debit_inr,
       sum(CASE l.dc WHEN 'C' THEN l.amount_local ELSE 0 END) AS credit_inr,
       sum(CASE l.dc WHEN 'D' THEN l.amount_local ELSE -l.amount_local END) AS balance_inr,
       sum(CASE l.dc WHEN 'D' THEN l.amount_group ELSE -l.amount_group END) AS balance_group
FROM journal_line l
JOIN journal_header h ON h.doc_id = l.doc_id AND h.status = 'posted'
JOIN gl_account a ON a.account_id = l.account_id
GROUP BY l.tenant_id, l.le_id, h.fiscal_year, a.code, a.name, a.acct_type;

CREATE VIEW v_gl_line_items WITH (security_invoker = true) AS     -- FBL3N
SELECT h.tenant_id, h.le_id, h.doc_number, h.doc_type, h.posting_date, h.fiscal_year, h.period,
       l.line_no, a.code AS account_code, l.dc, l.amount_doc, h.doc_currency, l.amount_local, l.amount_group,
       l.pc_id, l.cc_id, l.segment_id, l.bplace_id, l.bp_id, l.line_text, h.reversed_by IS NOT NULL AS reversed
FROM journal_line l JOIN journal_header h ON h.doc_id = l.doc_id AND h.status = 'posted'
JOIN gl_account a ON a.account_id = l.account_id;

CREATE VIEW v_bp_ledger WITH (security_invoker = true) AS         -- FBL1N / FBL5N
SELECT h.tenant_id, h.le_id, b.code AS bp_code, b.name AS bp_name, l.bp_role, h.doc_number, h.posting_date,
       l.due_date, l.dc, l.amount_local, sum(CASE l.dc WHEN 'D' THEN l.amount_local ELSE -l.amount_local END)
         OVER (PARTITION BY h.le_id, l.bp_id, l.bp_role ORDER BY h.posting_date, h.doc_number, l.line_no) AS running_inr
FROM journal_line l JOIN journal_header h ON h.doc_id = l.doc_id AND h.status = 'posted'
JOIN business_partner b ON b.bp_id = l.bp_id;

-- =====================================================================
-- 11. Audit trail (append-only, hash-chained per tenant)
-- =====================================================================
CREATE TABLE audit_chain_head (
  tenant_id  uuid PRIMARY KEY,
  last_seq   bigint NOT NULL DEFAULT 0,
  last_hash  bytea NOT NULL DEFAULT '\x00'::bytea
);

CREATE TABLE audit_event (
  tenant_id   uuid NOT NULL,
  seq         bigint NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  table_name  text NOT NULL,
  record_key  text NOT NULL,
  action      text NOT NULL,
  before_val  jsonb,
  after_val   jsonb,
  user_id     uuid,
  client_ip   inet,
  request_id  text,
  reason      text,
  prev_hash   bytea NOT NULL,
  hash        bytea NOT NULL,
  PRIMARY KEY (tenant_id, seq)
);

CREATE FUNCTION audit_hash(prev bytea, e audit_event) RETURNS bytea LANGUAGE sql IMMUTABLE AS $$
  SELECT sha256(prev || convert_to(concat_ws('|', e.tenant_id, e.seq, e.occurred_at, e.table_name,
         e.record_key, e.action, e.before_val::text, e.after_val::text, e.user_id, e.client_ip,
         e.request_id, e.reason), 'UTF8')) $$;

CREATE FUNCTION write_audit(p_tenant uuid, p_table text, p_key text, p_action text,
                            p_before jsonb, p_after jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = erp, public AS $$
DECLARE hd audit_chain_head; e audit_event;
BEGIN
  INSERT INTO audit_chain_head (tenant_id) VALUES (p_tenant) ON CONFLICT DO NOTHING;
  SELECT * INTO hd FROM audit_chain_head WHERE tenant_id = p_tenant FOR UPDATE;
  e.tenant_id := p_tenant; e.seq := hd.last_seq + 1; e.occurred_at := clock_timestamp();
  e.table_name := p_table; e.record_key := p_key; e.action := p_action;
  e.before_val := p_before; e.after_val := p_after; e.user_id := current_app_user();
  e.client_ip := nullif(current_setting('app.client_ip', true), '')::inet;
  e.request_id := nullif(current_setting('app.request_id', true), '');
  e.reason := nullif(current_setting('erp.audit_reason', true), '');
  e.prev_hash := hd.last_hash;
  e.hash := audit_hash(hd.last_hash, e);
  INSERT INTO audit_event SELECT e.*;
  UPDATE audit_chain_head SET last_seq = e.seq, last_hash = e.hash WHERE tenant_id = p_tenant;
END $$;

CREATE FUNCTION trg_audit() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE o jsonb := CASE WHEN TG_OP <> 'INSERT' THEN to_jsonb(OLD) END;
        n jsonb := CASE WHEN TG_OP <> 'DELETE' THEN to_jsonb(NEW) END;
        k text; act text := lower(TG_OP);
BEGIN
  k := coalesce(n, o) ->> TG_ARGV[0];
  IF TG_TABLE_NAME = 'journal_header' AND TG_OP = 'UPDATE' AND (o->>'status') IS DISTINCT FROM (n->>'status') THEN
    act := n->>'status';                       -- submitted / posted / rejected
  END IF;
  PERFORM write_audit((coalesce(n, o)->>'tenant_id')::uuid, TG_TABLE_NAME, k, act, o, n);
  RETURN NULL;
END $$;

DO $$ DECLARE r record; BEGIN
  FOR r IN SELECT * FROM (VALUES
     ('legal_entity','le_id'), ('business_place','bplace_id'), ('plant','plant_id'),
     ('warehouse','warehouse_id'), ('storage_location','sloc_id'), ('segment','segment_id'),
     ('profit_centre','pc_id'), ('profit_centre_le','pc_id'), ('cost_centre','cc_id'),
     ('app_user','user_id'), ('user_le_role','user_id'), ('period_status','le_id'),
     ('exchange_rate','from_currency'), ('gl_account','account_id'), ('gl_account_le','account_id'),
     ('business_partner','bp_id'), ('bp_gstin','bp_id'), ('bp_le_role','bp_id'),
     ('number_series','doc_type'), ('journal_header','doc_id'), ('journal_line','doc_id')) v(t, k)
  LOOP
    EXECUTE format('CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON %I
                    FOR EACH ROW EXECUTE FUNCTION trg_audit(%L)', r.t, r.k);
  END LOOP;
END $$;

-- Append-only: refuse update/delete of audit rows for everyone
CREATE FUNCTION trg_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'ERP-AUD-001: audit records are append-only'; END $$;
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON audit_event
  FOR EACH STATEMENT EXECUTE FUNCTION trg_append_only();

-- Verify a tenant's chain; returns first broken seq or NULL
CREATE FUNCTION verify_audit_chain(p_tenant uuid) RETURNS bigint LANGUAGE plpgsql STABLE AS $$
DECLARE e audit_event; prev bytea := '\x00'::bytea; expect bigint := 1;
BEGIN
  FOR e IN SELECT * FROM audit_event WHERE tenant_id = p_tenant ORDER BY seq LOOP
    IF e.seq <> expect OR e.prev_hash <> prev OR e.hash <> audit_hash(prev, e) THEN RETURN e.seq; END IF;
    prev := e.hash; expect := expect + 1;
  END LOOP;
  RETURN NULL;
END $$;

-- =====================================================================
-- 12. Row-level security
-- =====================================================================
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['legal_entity','business_place','plant','warehouse','storage_location','segment',
     'profit_centre','profit_centre_le','cost_centre','app_user','user_le_role','fiscal_period','period_status',
     'exchange_rate','gl_account','gl_account_le','business_partner','bp_gstin','bp_le_role','number_series',
     'journal_header','journal_line','audit_event','audit_chain_head']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = current_tenant())
                    WITH CHECK (tenant_id = current_tenant())', t);
  END LOOP;
  EXECUTE 'ALTER TABLE tenant ENABLE ROW LEVEL SECURITY';
  EXECUTE 'CREATE POLICY tenant_self ON tenant USING (tenant_id = current_tenant())';
END $$;

GRANT SELECT ON ALL TABLES IN SCHEMA erp TO erp_app;
GRANT INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA erp TO erp_app;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON audit_event, audit_chain_head FROM erp_app;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA erp TO erp_app;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA erp TO erp_app;


-- Pin search_path on every function in the schema (robust to callers' settings, and safe for SECURITY DEFINER)
DO $$ DECLARE f record; BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = 'erp' AND p.prokind = 'f' LOOP
    EXECUTE format('ALTER FUNCTION %s SET search_path = erp, public', f.sig);
  END LOOP;
END $$;

-- =====================================================================
-- 13. Reference data
-- =====================================================================
INSERT INTO currency VALUES ('INR','Indian Rupee',2), ('USD','US Dollar',2), ('EUR','Euro',2),
                            ('GBP','Pound Sterling',2), ('AED','UAE Dirham',2);
INSERT INTO doc_type VALUES ('JV','Manual journal',true,'manual'),
                            ('RV','Reversal',false,'reversal'),
                            ('OB','Opening balance',true,'opening_balance');

COMMIT;
