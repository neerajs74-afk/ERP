-- =====================================================================
-- ERP Phase 0  0003  (v0.1, 2026-12-19) — decisions of Neeraj, 19 Dec 2026
--  1. Document numbers stored as parts: prefix + running serial (+ display).
--     GST series are checked against the 16-character limit (CGST Rule 46(b)).
--  2. Permission-based roles. Approval flow per LE is optional:
--       direct        users with journal.post_direct post their own journals
--       maker_checker every manual journal needs a second person
--       tiered        maker-checker, and above the LE limit a holder of
--                     journal.approve_above_limit
--     Segregation-of-duties rules block or flag conflicting permissions.
--  3. Opening balances lock only on an exact match with the legacy trial
--     balance. After the lock they are never altered: an OC (opening balance
--     correction) document posts the difference, references the OB document,
--     carries evidence files and always needs a second person.
-- =====================================================================
BEGIN;
SET search_path = erp, public;

-- ------------------------------------------------------------------ 1. numbering parts
ALTER TABLE journal_header ADD COLUMN doc_prefix text, ADD COLUMN doc_seq bigint;

CREATE FUNCTION next_doc_number_parts(p_tenant uuid, p_le uuid, p_fy smallint, p_type varchar,
                                      OUT doc_number text, OUT doc_prefix text, OUT doc_seq bigint)
LANGUAGE plpgsql AS $$
DECLARE le legal_entity; s number_series; v_scope series_scope; v_scope_id uuid; pat text;
BEGIN
  SELECT * INTO le FROM legal_entity WHERE le_id = p_le AND tenant_id = p_tenant;
  IF le.independent_rollout THEN v_scope := 'standard'; v_scope_id := p_tenant;
  ELSE v_scope := 'le'; v_scope_id := p_le; END IF;
  INSERT INTO number_series (tenant_id, scope, scope_id, fiscal_year, doc_type, pattern)
  VALUES (p_tenant, v_scope, v_scope_id, p_fy, p_type,
          CASE v_scope WHEN 'standard' THEN '{T}/{FY}/{SEQ6}' ELSE '{T}/{LE}/{FY}/{SEQ6}' END)
  ON CONFLICT DO NOTHING;
  SELECT * INTO s FROM number_series
   WHERE tenant_id = p_tenant AND scope = v_scope AND scope_id = v_scope_id AND fiscal_year = p_fy AND doc_type = p_type
   FOR UPDATE;
  pat := replace(replace(replace(s.pattern, '{T}', p_type), '{LE}', le.code), '{FY}', fy_label(p_fy));
  doc_seq := s.next_value;
  doc_number := replace(replace(pat, '{SEQ6}', lpad(doc_seq::text, 6, '0')), '{SEQ5}', lpad(doc_seq::text, 5, '0'));
  doc_prefix := replace(replace(pat, '{SEQ6}', ''), '{SEQ5}', '');
  IF s.scope = 'gstin' AND length(doc_number) > 16 THEN
    RAISE EXCEPTION 'ERP-NUM-002: % has % characters; GST document numbers allow 16 (Rule 46(b))', doc_number, length(doc_number);
  END IF;
  UPDATE number_series SET next_value = next_value + 1
   WHERE tenant_id = s.tenant_id AND scope = s.scope AND scope_id = s.scope_id AND fiscal_year = s.fiscal_year AND doc_type = s.doc_type;
END $$;

-- Keep the old single-value function for callers that only need the display number
CREATE OR REPLACE FUNCTION next_doc_number(p_tenant uuid, p_le uuid, p_fy smallint, p_type varchar)
RETURNS text LANGUAGE sql AS $$ SELECT doc_number FROM next_doc_number_parts(p_tenant, p_le, p_fy, p_type) $$;

ALTER TABLE number_series ADD CONSTRAINT gst_pattern_chars
  CHECK (scope <> 'gstin' OR pattern ~ '^[A-Za-z0-9/{}-]+$');

-- ------------------------------------------------------------------ 2. permissions and roles
CREATE TABLE permission (
  code        text PRIMARY KEY,
  description text NOT NULL,
  sensitive   boolean NOT NULL DEFAULT false      -- holders must use a second factor
);
INSERT INTO permission VALUES
 ('report.view',                 'View reports and ledgers', false),
 ('journal.view',                'View journals', false),
 ('journal.create',              'Create and submit journals', false),
 ('journal.edit',                'Edit own draft or rejected journals', false),
 ('journal.delete',              'Discard own draft or rejected journals', false),
 ('journal.approve',             'Approve or reject journals of others', false),
 ('journal.approve_above_limit', 'Approve journals above the LE limit', true),
 ('journal.post_direct',         'Post own journals without a second person (LE in direct mode only)', false),
 ('journal.reverse',             'Reverse posted journals', false),
 ('period.manage',               'Open and close posting periods', true),
 ('period.reopen',               'Reopen a closed period', true),
 ('migration.manage',            'Load and lock opening balances; raise corrections', true),
 ('master.manage',               'Maintain master data', false),
 ('user.manage',                 'Manage users, roles and setup links', true);

CREATE TABLE role (
  tenant_id  uuid NOT NULL REFERENCES tenant,
  code       text NOT NULL CHECK (code ~ '^[a-z][a-z0-9_]{1,39}$'),
  name       text NOT NULL,
  is_system  boolean NOT NULL DEFAULT false,
  PRIMARY KEY (tenant_id, code)
);
CREATE TABLE role_permission (
  tenant_id  uuid NOT NULL,
  role_code  text NOT NULL,
  perm       text NOT NULL REFERENCES permission,
  PRIMARY KEY (tenant_id, role_code, perm),
  FOREIGN KEY (tenant_id, role_code) REFERENCES role ON DELETE CASCADE
);

-- Segregation of duties: pairs of permissions one person must not hold together in one LE
CREATE TABLE sod_rule (
  perm_a  text NOT NULL REFERENCES permission,
  perm_b  text NOT NULL REFERENCES permission,
  level   text NOT NULL CHECK (level IN ('block', 'warn')),
  reason  text NOT NULL,
  PRIMARY KEY (perm_a, perm_b)
);
INSERT INTO sod_rule VALUES
 ('user.manage',      'journal.approve',             'block', 'Could create a user and approve that user''s journals'),
 ('user.manage',      'journal.post_direct',         'block', 'Could grant themselves rights and post unchecked'),
 ('user.manage',      'journal.approve_above_limit', 'block', 'Could create a user and approve large journals for them'),
 ('period.reopen',    'journal.post_direct',         'block', 'Could reopen a closed period and post into it unchecked'),
 ('journal.post_direct', 'journal.approve',          'warn',  'Posts own journals and approves others; review who checks this person'),
 ('migration.manage', 'journal.post_direct',         'warn',  'Loads opening balances and posts unchecked; corrections still need a second person');

CREATE FUNCTION seed_default_roles(p_tenant uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO role (tenant_id, code, name, is_system) VALUES
   (p_tenant, 'viewer',             'Viewer', true),
   (p_tenant, 'accountant',         'Accountant', true),
   (p_tenant, 'accountant_direct',  'Accountant (posts directly)', true),
   (p_tenant, 'approver',           'Approver', true),
   (p_tenant, 'finance_manager',    'Finance Manager', true),
   (p_tenant, 'finance_controller', 'Finance Controller', true),
   (p_tenant, 'super_admin',        'Super Admin', true)
  ON CONFLICT DO NOTHING;
  INSERT INTO role_permission (tenant_id, role_code, perm)
  SELECT p_tenant, r, p FROM (VALUES
   ('viewer','report.view'), ('viewer','journal.view'),
   ('accountant','report.view'), ('accountant','journal.view'), ('accountant','journal.create'),
   ('accountant','journal.edit'), ('accountant','journal.delete'),
   ('accountant_direct','report.view'), ('accountant_direct','journal.view'), ('accountant_direct','journal.create'),
   ('accountant_direct','journal.edit'), ('accountant_direct','journal.delete'), ('accountant_direct','journal.post_direct'),
   ('accountant_direct','journal.reverse'),
   ('approver','report.view'), ('approver','journal.view'), ('approver','journal.approve'), ('approver','journal.reverse'),
   ('finance_manager','report.view'), ('finance_manager','journal.view'), ('finance_manager','journal.approve'),
   ('finance_manager','journal.approve_above_limit'), ('finance_manager','journal.reverse'),
   ('finance_controller','report.view'), ('finance_controller','journal.view'), ('finance_controller','journal.create'),
   ('finance_controller','journal.edit'), ('finance_controller','journal.delete'), ('finance_controller','journal.reverse'),
   ('finance_controller','period.manage'), ('finance_controller','migration.manage'), ('finance_controller','master.manage'),
   ('super_admin','report.view'), ('super_admin','journal.view'), ('super_admin','period.reopen'),
   ('super_admin','master.manage'), ('super_admin','user.manage')) v(r, p)
  ON CONFLICT DO NOTHING;
END $$;

SELECT seed_default_roles(tenant_id) FROM tenant;
CREATE FUNCTION trg_tenant_roles() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN PERFORM seed_default_roles(NEW.tenant_id); RETURN NULL; END $$;
CREATE TRIGGER default_roles AFTER INSERT ON tenant FOR EACH ROW EXECUTE FUNCTION trg_tenant_roles();

-- user_le_role.role: enum -> tenant role code
ALTER TABLE user_le_role ALTER COLUMN role TYPE text USING role::text;
ALTER TABLE user_le_role ADD FOREIGN KEY (tenant_id, role) REFERENCES role (tenant_id, code);

CREATE FUNCTION user_perms(p_user uuid, p_le uuid) RETURNS text[] LANGUAGE sql STABLE AS $$
  SELECT coalesce(array_agg(DISTINCT rp.perm ORDER BY rp.perm), '{}')
    FROM user_le_role ur JOIN role_permission rp ON rp.tenant_id = ur.tenant_id AND rp.role_code = ur.role
   WHERE ur.user_id = p_user AND ur.le_id = p_le $$;

CREATE FUNCTION user_can(p_user uuid, p_le uuid, p_perm text) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM user_le_role ur JOIN role_permission rp ON rp.tenant_id = ur.tenant_id AND rp.role_code = ur.role
                  WHERE ur.user_id = p_user AND ur.le_id = p_le AND rp.perm = p_perm) $$;

CREATE FUNCTION user_can_any_le(p_user uuid, p_perm text) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM user_le_role ur JOIN role_permission rp ON rp.tenant_id = ur.tenant_id AND rp.role_code = ur.role
                  WHERE ur.user_id = p_user AND rp.perm = p_perm) $$;

-- SoD conflicts a user would hold in an LE (optionally with an extra role added)
CREATE FUNCTION sod_conflicts(p_user uuid, p_le uuid)
RETURNS TABLE (perm_a text, perm_b text, level text, reason text) LANGUAGE sql STABLE AS $$
  SELECT s.perm_a, s.perm_b, s.level, s.reason FROM sod_rule s
   WHERE s.perm_a = ANY (user_perms(p_user, p_le)) AND s.perm_b = ANY (user_perms(p_user, p_le)) $$;

CREATE FUNCTION sod_enforce(p_user uuid, p_le uuid, p_tenant uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE c record;
BEGIN
  FOR c IN SELECT * FROM sod_conflicts(p_user, p_le) LOOP
    IF c.level = 'block' THEN
      RAISE EXCEPTION 'ERP-SOD-001: conflicting authorities % and %: %', c.perm_a, c.perm_b, c.reason;
    END IF;
    PERFORM write_audit(p_tenant, 'sod', p_user::text, 'sod_warning', NULL,
                        jsonb_build_object('le_id', p_le, 'perms', jsonb_build_array(c.perm_a, c.perm_b), 'reason', c.reason));
  END LOOP;
END $$;

CREATE FUNCTION trg_sod_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r record;
BEGIN
  IF TG_TABLE_NAME = 'user_le_role' THEN
    PERFORM sod_enforce(NEW.user_id, NEW.le_id, NEW.tenant_id);
  ELSE   -- role_permission: every holder of the role in every LE
    FOR r IN SELECT DISTINCT user_id, le_id FROM user_le_role WHERE tenant_id = NEW.tenant_id AND role = NEW.role_code LOOP
      PERFORM sod_enforce(r.user_id, r.le_id, NEW.tenant_id);
    END LOOP;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER sod_check AFTER INSERT OR UPDATE ON user_le_role
  DEFERRABLE INITIALLY IMMEDIATE FOR EACH ROW EXECUTE FUNCTION trg_sod_check();
CREATE CONSTRAINT TRIGGER sod_check AFTER INSERT OR UPDATE ON role_permission
  DEFERRABLE INITIALLY IMMEDIATE FOR EACH ROW EXECUTE FUNCTION trg_sod_check();

-- Second factor: anyone holding a sensitive permission anywhere, or flagged
CREATE OR REPLACE FUNCTION user_needs_mfa(p_user uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT coalesce((SELECT mfa_required FROM app_user WHERE user_id = p_user), false)
      OR EXISTS (SELECT 1 FROM user_le_role ur
                   JOIN role_permission rp ON rp.tenant_id = ur.tenant_id AND rp.role_code = ur.role
                   JOIN permission p ON p.code = rp.perm
                  WHERE ur.user_id = p_user AND p.sensitive) $$;

-- Approval mode per LE
ALTER TABLE legal_entity ADD COLUMN approval_mode text NOT NULL DEFAULT 'tiered'
  CHECK (approval_mode IN ('direct', 'maker_checker', 'tiered'));

-- RLS and grants for the new tenant tables
ALTER TABLE role ENABLE ROW LEVEL SECURITY;            ALTER TABLE role FORCE ROW LEVEL SECURITY;
ALTER TABLE role_permission ENABLE ROW LEVEL SECURITY; ALTER TABLE role_permission FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON role USING (tenant_id = current_tenant()) WITH CHECK (tenant_id = current_tenant());
CREATE POLICY tenant_isolation ON role_permission USING (tenant_id = current_tenant()) WITH CHECK (tenant_id = current_tenant());
GRANT SELECT ON permission, sod_rule TO erp_app, erp_auth;
GRANT SELECT, INSERT, UPDATE, DELETE ON role, role_permission TO erp_app;
GRANT SELECT ON role, role_permission TO erp_auth;
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON role FOR EACH ROW EXECUTE FUNCTION trg_audit('code');
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON role_permission FOR EACH ROW EXECUTE FUNCTION trg_audit('role_code');

-- ------------------------------------------------------------------ 3. evidence and OB corrections
INSERT INTO doc_type VALUES ('OC', 'Opening balance correction', true, 'opening_balance');
ALTER TABLE journal_header ADD COLUMN corrects_doc uuid REFERENCES journal_header;
ALTER TABLE journal_header ADD CONSTRAINT oc_refs_ob CHECK ((doc_type = 'OC') = (corrects_doc IS NOT NULL));

CREATE TABLE journal_evidence (
  evidence_id   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL,
  doc_id        uuid NOT NULL,
  file_name     text NOT NULL CHECK (length(file_name) BETWEEN 1 AND 200),
  content_type  text NOT NULL,
  size_bytes    integer NOT NULL CHECK (size_bytes BETWEEN 1 AND 10485760),
  sha256        bytea NOT NULL,
  content       bytea NOT NULL,                 -- moves to object storage later; sha256 stays the proof
  note          text,
  uploaded_by   uuid NOT NULL,
  uploaded_at   timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, doc_id) REFERENCES journal_header (tenant_id, doc_id),
  CHECK (sha256 = sha256(content))
);
CREATE INDEX journal_evidence_doc ON journal_evidence (doc_id);
ALTER TABLE journal_evidence ENABLE ROW LEVEL SECURITY; ALTER TABLE journal_evidence FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON journal_evidence USING (tenant_id = current_tenant()) WITH CHECK (tenant_id = current_tenant());
GRANT SELECT, INSERT ON journal_evidence TO erp_app;
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON journal_evidence FOR EACH STATEMENT EXECUTE FUNCTION trg_append_only();
-- audit records the file's fingerprint, not its bytes
CREATE FUNCTION trg_evidence_audit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM write_audit(NEW.tenant_id, 'journal_evidence', NEW.doc_id::text, 'evidence_added', NULL,
    jsonb_build_object('evidence_id', NEW.evidence_id, 'file', NEW.file_name, 'bytes', NEW.size_bytes,
                       'sha256', encode(NEW.sha256, 'hex'), 'note', NEW.note));
  RETURN NULL;
END $$;
CREATE TRIGGER audit AFTER INSERT ON journal_evidence FOR EACH ROW EXECUTE FUNCTION trg_evidence_audit();

-- Legacy trial balance, uploaded for the exact-match check before the lock
CREATE TABLE legacy_tb (
  tenant_id    uuid NOT NULL,
  le_id        uuid NOT NULL,
  account_code varchar(10) NOT NULL,
  balance_inr  numeric(19,2) NOT NULL,          -- debit positive, credit negative
  uploaded_by  uuid NOT NULL,
  uploaded_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, le_id, account_code),
  FOREIGN KEY (tenant_id, le_id) REFERENCES legal_entity (tenant_id, le_id)
);
ALTER TABLE legacy_tb ENABLE ROW LEVEL SECURITY; ALTER TABLE legacy_tb FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON legacy_tb USING (tenant_id = current_tenant()) WITH CHECK (tenant_id = current_tenant());
GRANT SELECT, INSERT, UPDATE, DELETE ON legacy_tb TO erp_app;
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON legacy_tb FOR EACH ROW EXECUTE FUNCTION trg_audit('account_code');

-- Comparison of posted opening balances with the legacy TB, per account
CREATE FUNCTION migration_compare(p_le uuid)
RETURNS TABLE (account_code text, legacy_inr numeric, loaded_inr numeric, difference numeric) LANGUAGE sql STABLE AS $$
  WITH loaded AS (
    SELECT a.code::text AS account_code, sum(CASE l.dc WHEN 'D' THEN l.amount_local ELSE -l.amount_local END) AS bal
      FROM journal_line l JOIN journal_header h ON h.doc_id = l.doc_id
      JOIN gl_account a ON a.account_id = l.account_id
      JOIN gl_account_le x ON x.account_id = l.account_id AND x.le_id = l.le_id
     WHERE h.le_id = p_le AND h.doc_type = 'OB' AND h.status = 'posted' AND NOT x.is_ob_clearing
     GROUP BY a.code),
  legacy AS (SELECT account_code::text, balance_inr FROM legacy_tb WHERE le_id = p_le)
  SELECT coalesce(g.account_code, d.account_code), coalesce(g.balance_inr, 0), coalesce(d.bal, 0),
         coalesce(d.bal, 0) - coalesce(g.balance_inr, 0)
    FROM legacy g FULL JOIN loaded d ON d.account_code = g.account_code
   ORDER BY 1 $$;

-- Lock: exact match on every account, OB clearing at zero, nothing waiting for approval
CREATE FUNCTION lock_migration(p_le uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE v_user uuid := current_app_user(); v_diff int; v_clear numeric; v_pending int;
BEGIN
  IF NOT user_can(v_user, p_le, 'migration.manage') THEN RAISE EXCEPTION 'ERP-OB-002: migration.manage needed'; END IF;
  IF EXISTS (SELECT 1 FROM legal_entity WHERE le_id = p_le AND migration_locked) THEN RAISE EXCEPTION 'ERP-OB-001: migration period is locked for this LE'; END IF;
  IF NOT EXISTS (SELECT 1 FROM legacy_tb WHERE le_id = p_le) THEN RAISE EXCEPTION 'ERP-OB-003: upload the legacy trial balance first'; END IF;
  SELECT count(*) INTO v_pending FROM journal_header WHERE le_id = p_le AND doc_type = 'OB' AND status IN ('draft', 'submitted', 'rejected');
  IF v_pending > 0 THEN RAISE EXCEPTION 'ERP-OB-004: % opening balance document(s) not posted or discarded', v_pending; END IF;
  SELECT coalesce(sum(CASE l.dc WHEN 'D' THEN l.amount_local ELSE -l.amount_local END), 0) INTO v_clear
    FROM journal_line l JOIN journal_header h ON h.doc_id = l.doc_id
    JOIN gl_account_le x ON x.account_id = l.account_id AND x.le_id = l.le_id
   WHERE h.le_id = p_le AND h.status = 'posted' AND x.is_ob_clearing;
  IF v_clear <> 0 THEN RAISE EXCEPTION 'ERP-OB-005: opening balance clearing account is % , not zero', v_clear; END IF;
  SELECT count(*) INTO v_diff FROM migration_compare(p_le) WHERE difference <> 0;
  IF v_diff > 0 THEN RAISE EXCEPTION 'ERP-OB-006: % account(s) differ from the legacy trial balance; exact match required', v_diff; END IF;
  UPDATE legal_entity SET migration_locked = true WHERE le_id = p_le;
  UPDATE period_status SET is_open = false, ever_closed = true WHERE le_id = p_le AND period = 0;
  PERFORM write_audit(current_tenant(), 'migration', p_le::text, 'migration_locked', NULL,
                      (SELECT jsonb_agg(to_jsonb(c)) FROM migration_compare(p_le) c));
END $$;

-- ------------------------------------------------------------------ workflow functions, permission-based
CREATE OR REPLACE FUNCTION post_internal(p_doc uuid, p_approver uuid) RETURNS text LANGUAGE plpgsql AS $$
DECLARE h journal_header; n record;
BEGIN
  SELECT * INTO h FROM journal_header WHERE doc_id = p_doc;
  SELECT * INTO n FROM next_doc_number_parts(h.tenant_id, h.le_id, h.fiscal_year, h.doc_type);
  UPDATE journal_header SET status = 'posted', doc_number = n.doc_number, doc_prefix = n.doc_prefix, doc_seq = n.doc_seq,
         approved_by = p_approver, posted_at = now() WHERE doc_id = p_doc;
  RETURN n.doc_number;
END $$;

-- Posting role group of a document for the period check
CREATE FUNCTION doc_role_group(p_type text) RETURNS posting_role_group LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN p_type = 'OB' THEN 'close'::posting_role_group ELSE 'finance' END $$;   -- OC posts in the open period

-- OC checks: after lock, references a posted OB of the same LE, has a reason and evidence
CREATE FUNCTION check_oc(p_doc uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE h journal_header; ob journal_header;
BEGIN
  SELECT * INTO h FROM journal_header WHERE doc_id = p_doc;
  IF h.doc_type <> 'OC' THEN RETURN; END IF;
  IF NOT EXISTS (SELECT 1 FROM legal_entity WHERE le_id = h.le_id AND migration_locked) THEN
    RAISE EXCEPTION 'ERP-OC-001: corrections are raised only after the opening balances are locked; until then fix the OB documents';
  END IF;
  SELECT * INTO ob FROM journal_header WHERE doc_id = h.corrects_doc;
  IF ob.doc_type IS DISTINCT FROM 'OB' OR ob.status <> 'posted' OR ob.le_id <> h.le_id THEN
    RAISE EXCEPTION 'ERP-OC-002: a correction must reference a posted opening balance document of the same LE';
  END IF;
  IF coalesce(length(trim(h.header_text)), 0) < 10 THEN
    RAISE EXCEPTION 'ERP-OC-003: state the reason for the correction in the header text (at least 10 characters)';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM journal_evidence WHERE doc_id = p_doc) THEN
    RAISE EXCEPTION 'ERP-OC-004: attach at least one evidence file before submitting';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION submit_journal(p_doc uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE h journal_header; le legal_entity; v_user uuid := current_app_user();
BEGIN
  SELECT * INTO h FROM journal_header WHERE doc_id = p_doc FOR UPDATE;
  SELECT * INTO le FROM legal_entity WHERE le_id = h.le_id;
  IF h.status NOT IN ('draft', 'rejected') THEN RAISE EXCEPTION 'ERP-WF-001: only a draft can be submitted'; END IF;
  IF h.doc_type IN ('OB', 'OC') THEN
    IF NOT user_can(v_user, h.le_id, 'migration.manage') THEN RAISE EXCEPTION 'ERP-WF-002: migration.manage needed for opening balances'; END IF;
  ELSIF NOT user_can(v_user, h.le_id, 'journal.create') THEN
    RAISE EXCEPTION 'ERP-WF-002: journal.create needed in this LE';
  END IF;
  PERFORM check_oc(p_doc);
  PERFORM validate_journal(p_doc, doc_role_group(h.doc_type));
  -- direct mode: a holder of journal.post_direct posts own manual journals at once (never OB or OC)
  IF le.approval_mode = 'direct' AND h.doc_type = 'JV' AND user_can(v_user, h.le_id, 'journal.post_direct') THEN
    UPDATE journal_header SET submitted_by = v_user WHERE doc_id = p_doc;
    PERFORM post_internal(p_doc, NULL);
    RETURN;
  END IF;
  UPDATE journal_header SET status = 'submitted', submitted_by = v_user WHERE doc_id = p_doc;
END $$;

CREATE OR REPLACE FUNCTION approve_journal(p_doc uuid, p_note text DEFAULT NULL) RETURNS text LANGUAGE plpgsql AS $$
DECLARE h journal_header; le legal_entity; v_user uuid := current_app_user(); v_total numeric;
BEGIN
  SELECT * INTO h FROM journal_header WHERE doc_id = p_doc FOR UPDATE;
  SELECT * INTO le FROM legal_entity WHERE le_id = h.le_id;
  IF h.status <> 'submitted' THEN RAISE EXCEPTION 'ERP-WF-003: only a submitted journal can be approved'; END IF;
  IF v_user = h.created_by OR v_user = h.submitted_by THEN RAISE EXCEPTION 'ERP-WF-004: maker cannot approve own journal'; END IF;
  IF NOT user_can(v_user, h.le_id, 'journal.approve') THEN RAISE EXCEPTION 'ERP-WF-006: journal.approve needed'; END IF;
  v_total := journal_total_inr(p_doc);
  IF le.approval_mode = 'tiered' AND v_total > le.jv_threshold_inr
     AND NOT user_can(v_user, h.le_id, 'journal.approve_above_limit') THEN
    RAISE EXCEPTION 'ERP-WF-005: journal of INR % is above the LE limit; a Finance Manager (journal.approve_above_limit) must approve', v_total;
  END IF;
  PERFORM check_oc(p_doc);
  PERFORM validate_journal(p_doc, doc_role_group(h.doc_type));
  UPDATE journal_header SET approval_note = p_note WHERE doc_id = p_doc;
  RETURN post_internal(p_doc, v_user);
END $$;

CREATE OR REPLACE FUNCTION reject_journal(p_doc uuid, p_note text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE h journal_header; v_user uuid := current_app_user();
BEGIN
  SELECT * INTO h FROM journal_header WHERE doc_id = p_doc FOR UPDATE;
  IF h.status <> 'submitted' THEN RAISE EXCEPTION 'ERP-WF-003: only a submitted journal can be rejected'; END IF;
  IF v_user = h.created_by THEN RAISE EXCEPTION 'ERP-WF-004: maker cannot reject own journal'; END IF;
  IF NOT user_can(v_user, h.le_id, 'journal.approve') THEN RAISE EXCEPTION 'ERP-WF-006: journal.approve needed'; END IF;
  UPDATE journal_header SET status = 'rejected', approval_note = p_note WHERE doc_id = p_doc;
END $$;

-- Discard own draft or rejected journal (journal.delete). Nothing is deleted; status becomes discarded.
CREATE FUNCTION discard_journal(p_doc uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE h journal_header; v_user uuid := current_app_user();
BEGIN
  SELECT * INTO h FROM journal_header WHERE doc_id = p_doc FOR UPDATE;
  IF h.status NOT IN ('draft', 'rejected') THEN RAISE EXCEPTION 'ERP-WF-008: only a draft or rejected journal can be discarded'; END IF;
  IF h.created_by <> v_user THEN RAISE EXCEPTION 'ERP-WF-009: only the maker can discard a journal'; END IF;
  IF NOT user_can(v_user, h.le_id, 'journal.delete') AND NOT user_can(v_user, h.le_id, 'migration.manage') THEN
    RAISE EXCEPTION 'ERP-WF-010: journal.delete needed';
  END IF;
  UPDATE journal_header SET status = 'discarded' WHERE doc_id = p_doc;
END $$;

CREATE OR REPLACE FUNCTION reverse_journal(p_doc uuid, p_posting_date date DEFAULT current_date, p_text text DEFAULT NULL)
RETURNS text LANGUAGE plpgsql AS $$
DECLARE h journal_header; v_user uuid := current_app_user(); r uuid; n text;
BEGIN
  SELECT * INTO h FROM journal_header WHERE doc_id = p_doc FOR UPDATE;
  IF h.status <> 'posted' THEN RAISE EXCEPTION 'ERP-FI-030: only a posted document can be reversed'; END IF;
  IF h.reversed_by IS NOT NULL THEN RAISE EXCEPTION 'ERP-FI-031: document already reversed'; END IF;
  IF h.doc_type = 'RV' THEN RAISE EXCEPTION 'ERP-FI-032: a reversal cannot be reversed; post a new journal'; END IF;
  IF h.doc_type IN ('OB', 'OC') THEN RAISE EXCEPTION 'ERP-FI-033: opening balances are never reversed; raise an evidenced correction (OC)'; END IF;
  IF NOT user_can(v_user, h.le_id, 'journal.reverse') THEN RAISE EXCEPTION 'ERP-WF-007: journal.reverse needed'; END IF;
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
  PERFORM set_config('erp.posting', 'on', true);
  UPDATE journal_line rl SET amount_local = ol.amount_local, amount_group = ol.amount_group
    FROM journal_line ol WHERE rl.doc_id = r AND ol.doc_id = p_doc AND ol.line_no = rl.line_no;
  PERFORM set_config('erp.posting', 'off', true);
  n := post_internal(r, NULL);
  UPDATE journal_header SET reversed_by = r WHERE doc_id = p_doc;
  RETURN n;
END $$;

CREATE OR REPLACE FUNCTION set_period(p_le uuid, p_fy smallint, p_period smallint, p_group posting_role_group,
                                      p_open boolean, p_reason text DEFAULT NULL) RETURNS void LANGUAGE plpgsql AS $$
DECLARE ps period_status; v_user uuid := current_app_user();
BEGIN
  SELECT * INTO ps FROM period_status WHERE le_id = p_le AND fiscal_year = p_fy AND period = p_period
     AND role_group = p_group FOR UPDATE;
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
   WHERE le_id = p_le AND fiscal_year = p_fy AND period = p_period AND role_group = p_group;
  PERFORM set_config('erp.audit_reason', '', true);
END $$;

-- Setup links need user.manage in the same tenant
CREATE OR REPLACE FUNCTION auth_issue_setup_token(p_token_hash bytea, p_user uuid, p_purpose text, p_hours int)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = erp, public AS $$
DECLARE u app_user; v_by uuid := current_app_user();
BEGIN
  SELECT * INTO u FROM app_user WHERE user_id = p_user;
  IF u.user_id IS NULL THEN RAISE EXCEPTION 'ERP-AUTH-020: user not found'; END IF;
  IF v_by IS NULL AND session_user = 'erp_app' THEN
    RAISE EXCEPTION 'ERP-AUTH-021: setup links need a signed-in user with user.manage';
  END IF;
  IF v_by IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM app_user a WHERE a.user_id = v_by AND a.tenant_id = u.tenant_id)
       OR NOT user_can_any_le(v_by, 'user.manage') THEN
      RAISE EXCEPTION 'ERP-AUTH-021: only a user with user.manage in this tenant can issue setup links';
    END IF;
  END IF;
  INSERT INTO setup_token (token_hash, tenant_id, user_id, purpose, issued_by, expires_at)
  VALUES (p_token_hash, u.tenant_id, p_user, p_purpose, v_by, now() + make_interval(hours => p_hours));
  PERFORM write_audit(u.tenant_id, 'auth', p_user::text, 'setup_link_issued', NULL, jsonb_build_object('purpose', p_purpose));
END $$;
GRANT EXECUTE ON FUNCTION user_can_any_le(uuid, text) TO erp_auth;

-- old role helpers are no longer used by any rule
DROP FUNCTION IF EXISTS user_has_role(uuid, uuid, app_role[]);
DROP FUNCTION IF EXISTS role_posting_group(app_role);

-- Pin search_path on every function (new and replaced)
DO $$ DECLARE f record; BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = 'erp' AND p.prokind = 'f' LOOP
    EXECUTE format('ALTER FUNCTION %s SET search_path = erp, public', f.sig);
  END LOOP;
END $$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA erp TO erp_app;
REVOKE EXECUTE ON FUNCTION auth_find_user(text, text), auth_record_login(uuid, boolean, inet) FROM PUBLIC;

COMMIT;
