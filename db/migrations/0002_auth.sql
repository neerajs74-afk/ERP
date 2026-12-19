-- =====================================================================
-- ERP Phase 0: production sign-in (ERP-12)  v0.1, 2026-12-19
-- Email + password, TOTP second factor (mandatory for admin roles),
-- server-side sessions, lockout, one-time setup tokens.
-- Login happens before the tenant is known, so lookups run through a few
-- SECURITY DEFINER functions owned by erp_auth (BYPASSRLS). Nothing else
-- in the application can read across tenants.
-- =====================================================================
BEGIN;
SET search_path = erp, public;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'erp_auth') THEN
    CREATE ROLE erp_auth NOLOGIN BYPASSRLS;
  END IF;
END $$;
GRANT USAGE ON SCHEMA erp TO erp_auth;

ALTER TABLE app_user
  ADD COLUMN password_hash   text,
  ADD COLUMN password_set_at timestamptz,
  ADD COLUMN mfa_secret_enc  text,            -- AES-256-GCM, key held by the API (MFA_KEY)
  ADD COLUMN mfa_enrolled_at timestamptz,
  ADD COLUMN failed_logins   smallint NOT NULL DEFAULT 0,
  ADD COLUMN locked_until    timestamptz,
  ADD COLUMN last_login_at   timestamptz;

-- Admin roles always need the second factor
CREATE FUNCTION user_needs_mfa(p_user uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT coalesce((SELECT mfa_required FROM app_user WHERE user_id = p_user), false)
      OR EXISTS (SELECT 1 FROM user_le_role WHERE user_id = p_user
                   AND role IN ('super_admin', 'finance_controller', 'senior_approver')) $$;

CREATE TABLE user_session (
  token_hash    bytea PRIMARY KEY,            -- sha256 of the cookie value; the token itself is never stored
  tenant_id     uuid NOT NULL,
  user_id       uuid NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL,         -- absolute limit
  mfa_passed    boolean NOT NULL DEFAULT false,
  client_ip     inet,
  user_agent    text,
  revoked_at    timestamptz,
  FOREIGN KEY (tenant_id, user_id) REFERENCES app_user (tenant_id, user_id)
);
CREATE INDEX user_session_user ON user_session (user_id) WHERE revoked_at IS NULL;

CREATE TABLE setup_token (                    -- one-time link to set a password
  token_hash  bytea PRIMARY KEY,
  tenant_id   uuid NOT NULL,
  user_id     uuid NOT NULL,
  purpose     text NOT NULL CHECK (purpose IN ('invite', 'reset')),
  issued_by   uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz,
  FOREIGN KEY (tenant_id, user_id) REFERENCES app_user (tenant_id, user_id)
);

ALTER TABLE user_session ENABLE ROW LEVEL SECURITY;  ALTER TABLE user_session FORCE ROW LEVEL SECURITY;
ALTER TABLE setup_token  ENABLE ROW LEVEL SECURITY;  ALTER TABLE setup_token  FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON user_session USING (tenant_id = current_tenant()) WITH CHECK (tenant_id = current_tenant());
CREATE POLICY tenant_isolation ON setup_token  USING (tenant_id = current_tenant()) WITH CHECK (tenant_id = current_tenant());
-- The app login never touches these tables directly
REVOKE ALL ON user_session, setup_token FROM erp_app;
GRANT SELECT, INSERT, UPDATE ON user_session, setup_token TO erp_auth;
GRANT SELECT, UPDATE ON app_user TO erp_auth;
GRANT SELECT ON tenant, user_le_role TO erp_auth;
GRANT EXECUTE ON FUNCTION write_audit(uuid, text, text, text, jsonb, jsonb) TO erp_auth;
-- Hide credential columns from the app login
REVOKE SELECT ON app_user FROM erp_app;
GRANT SELECT (user_id, tenant_id, email, display_name, mfa_required, active, mfa_enrolled_at, last_login_at) ON app_user TO erp_app;
REVOKE UPDATE ON app_user FROM erp_app;
GRANT UPDATE (email, display_name, mfa_required, active) ON app_user TO erp_app;

-- Audit trigger must not copy secrets into the audit trail
CREATE OR REPLACE FUNCTION trg_audit() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE o jsonb := CASE WHEN TG_OP <> 'INSERT' THEN to_jsonb(OLD) END;
        n jsonb := CASE WHEN TG_OP <> 'DELETE' THEN to_jsonb(NEW) END;
        k text; act text := lower(TG_OP);
BEGIN
  IF TG_TABLE_NAME = 'app_user' THEN
    o := o - 'password_hash' - 'mfa_secret_enc';
    n := n - 'password_hash' - 'mfa_secret_enc';
    IF TG_OP = 'UPDATE' AND o = n THEN RETURN NULL; END IF;   -- only secrets or counters changed
  END IF;
  k := coalesce(n, o) ->> TG_ARGV[0];
  IF TG_TABLE_NAME = 'journal_header' AND TG_OP = 'UPDATE' AND (o->>'status') IS DISTINCT FROM (n->>'status') THEN
    act := n->>'status';
  END IF;
  PERFORM write_audit((coalesce(n, o)->>'tenant_id')::uuid, TG_TABLE_NAME, k, act, o, n);
  RETURN NULL;
END $$;

-- ---------------------------------------------------------------- auth functions
-- Candidates for an email (one per tenant). Returns the hash so the API can
-- verify it; nothing is returned for inactive users.
CREATE FUNCTION auth_find_user(p_email text, p_tenant_code text)
RETURNS TABLE (tenant_id uuid, tenant_code text, user_id uuid, password_hash text,
               locked_until timestamptz, needs_mfa boolean, mfa_enrolled boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = erp, public AS $$
  SELECT u.tenant_id, t.code::text, u.user_id, u.password_hash, u.locked_until,
         user_needs_mfa(u.user_id), u.mfa_enrolled_at IS NOT NULL
    FROM app_user u JOIN tenant t ON t.tenant_id = u.tenant_id
   WHERE lower(u.email) = lower(p_email) AND u.active
     AND (p_tenant_code IS NULL OR t.code = upper(p_tenant_code))
$$;

-- Record a login outcome; lock after 5 failures for 15 minutes.
CREATE FUNCTION auth_record_login(p_user uuid, p_ok boolean, p_ip inet) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = erp, public AS $$
DECLARE u app_user;
BEGIN
  SELECT * INTO u FROM app_user WHERE user_id = p_user FOR UPDATE;
  IF p_ok THEN
    UPDATE app_user SET failed_logins = 0, locked_until = NULL, last_login_at = now() WHERE user_id = p_user;
  ELSE
    UPDATE app_user SET failed_logins = failed_logins + 1,
           locked_until = CASE WHEN failed_logins + 1 >= 5 THEN now() + interval '15 minutes' ELSE locked_until END
     WHERE user_id = p_user;
  END IF;
  PERFORM set_config('app.user_id', p_user::text, true);
  PERFORM set_config('app.client_ip', coalesce(host(p_ip), ''), true);
  PERFORM write_audit(u.tenant_id, 'auth', p_user::text, CASE WHEN p_ok THEN 'login_success' ELSE 'login_failed' END,
                      NULL, jsonb_build_object('email', u.email));
END $$;

CREATE FUNCTION auth_create_session(p_token_hash bytea, p_user uuid, p_ip inet, p_agent text, p_hours int)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = erp, public AS $$
  INSERT INTO user_session (token_hash, tenant_id, user_id, expires_at, client_ip, user_agent)
  SELECT p_token_hash, tenant_id, user_id, now() + make_interval(hours => p_hours), p_ip, left(p_agent, 300)
    FROM app_user WHERE user_id = p_user
$$;

-- Validate a session: not revoked, not past absolute expiry, not idle too long. Touches last_seen.
CREATE FUNCTION auth_check_session(p_token_hash bytea, p_idle_minutes int)
RETURNS TABLE (tenant_id uuid, user_id uuid, mfa_passed boolean, needs_mfa boolean, mfa_enrolled boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = erp, public AS $$
DECLARE s user_session;
BEGIN
  SELECT * INTO s FROM user_session WHERE token_hash = p_token_hash FOR UPDATE;
  IF s.token_hash IS NULL OR s.revoked_at IS NOT NULL OR s.expires_at < now()
     OR s.last_seen_at < now() - make_interval(mins => p_idle_minutes)
     OR NOT EXISTS (SELECT 1 FROM app_user WHERE app_user.user_id = s.user_id AND active) THEN
    RETURN;
  END IF;
  UPDATE user_session SET last_seen_at = now() WHERE token_hash = p_token_hash;
  RETURN QUERY SELECT s.tenant_id, s.user_id, s.mfa_passed, user_needs_mfa(s.user_id),
                      (SELECT mfa_enrolled_at IS NOT NULL FROM app_user WHERE app_user.user_id = s.user_id);
END $$;

CREATE FUNCTION auth_revoke_session(p_token_hash bytea) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = erp, public AS $$
  UPDATE user_session SET revoked_at = now() WHERE token_hash = p_token_hash AND revoked_at IS NULL
$$;

-- MFA: read the encrypted secret / store it on enrolment / mark the session passed
CREATE FUNCTION auth_get_mfa(p_user uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = erp, public AS $$
  SELECT mfa_secret_enc FROM app_user WHERE user_id = p_user $$;

CREATE FUNCTION auth_set_mfa(p_user uuid, p_secret_enc text, p_enrolled boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = erp, public AS $$
DECLARE u app_user;
BEGIN
  SELECT * INTO u FROM app_user WHERE user_id = p_user;
  IF u.mfa_enrolled_at IS NOT NULL AND NOT p_enrolled THEN
    RAISE EXCEPTION 'ERP-AUTH-010: second factor already enrolled';
  END IF;
  UPDATE app_user SET mfa_secret_enc = p_secret_enc,
         mfa_enrolled_at = CASE WHEN p_enrolled THEN now() ELSE NULL END WHERE user_id = p_user;
  IF p_enrolled THEN
    PERFORM set_config('app.user_id', p_user::text, true);
    PERFORM write_audit(u.tenant_id, 'auth', p_user::text, 'mfa_enrolled', NULL, NULL);
  END IF;
END $$;

CREATE FUNCTION auth_session_mfa_passed(p_token_hash bytea) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = erp, public AS $$
DECLARE s user_session;
BEGIN
  UPDATE user_session SET mfa_passed = true WHERE token_hash = p_token_hash RETURNING * INTO s;
  PERFORM set_config('app.user_id', s.user_id::text, true);
  PERFORM write_audit(s.tenant_id, 'auth', s.user_id::text, 'mfa_passed', NULL, NULL);
END $$;

-- Setup tokens: issued by a Super Admin of the tenant (or by migration scripts),
-- used once to set a password. Using one revokes all existing sessions of that user.
CREATE FUNCTION auth_issue_setup_token(p_token_hash bytea, p_user uuid, p_purpose text, p_hours int)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = erp, public AS $$
DECLARE u app_user; v_by uuid := current_app_user();
BEGIN
  SELECT * INTO u FROM app_user WHERE user_id = p_user;
  IF u.user_id IS NULL THEN RAISE EXCEPTION 'ERP-AUTH-020: user not found'; END IF;
  IF v_by IS NULL AND session_user = 'erp_app' THEN
    RAISE EXCEPTION 'ERP-AUTH-021: setup links need a signed-in Super Admin';
  END IF;
  IF v_by IS NOT NULL THEN       -- called from the API: caller must be a Super Admin in the same tenant
    IF NOT EXISTS (SELECT 1 FROM app_user a JOIN user_le_role r ON r.user_id = a.user_id
                    WHERE a.user_id = v_by AND a.tenant_id = u.tenant_id AND r.role = 'super_admin') THEN
      RAISE EXCEPTION 'ERP-AUTH-021: only a Super Admin of this tenant can issue setup links';
    END IF;
  END IF;
  INSERT INTO setup_token (token_hash, tenant_id, user_id, purpose, issued_by, expires_at)
  VALUES (p_token_hash, u.tenant_id, p_user, p_purpose, v_by, now() + make_interval(hours => p_hours));
  PERFORM write_audit(u.tenant_id, 'auth', p_user::text, 'setup_link_issued', NULL, jsonb_build_object('purpose', p_purpose));
END $$;

CREATE FUNCTION auth_use_setup_token(p_token_hash bytea, p_password_hash text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = erp, public AS $$
DECLARE t setup_token;
BEGIN
  SELECT * INTO t FROM setup_token WHERE token_hash = p_token_hash FOR UPDATE;
  IF t.token_hash IS NULL OR t.used_at IS NOT NULL OR t.expires_at < now() THEN
    RAISE EXCEPTION 'ERP-AUTH-022: this link is invalid, used or expired';
  END IF;
  UPDATE setup_token SET used_at = now() WHERE token_hash = p_token_hash;
  UPDATE app_user SET password_hash = p_password_hash, password_set_at = now(), failed_logins = 0, locked_until = NULL
   WHERE user_id = t.user_id;
  UPDATE user_session SET revoked_at = now() WHERE user_id = t.user_id AND revoked_at IS NULL;
  PERFORM set_config('app.user_id', t.user_id::text, true);
  PERFORM write_audit(t.tenant_id, 'auth', t.user_id::text, 'password_set', NULL, jsonb_build_object('purpose', t.purpose));
  RETURN t.user_id;
END $$;

CREATE FUNCTION auth_find_user_email(p_user uuid) RETURNS TABLE (email text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = erp, public AS $$
  SELECT email FROM app_user WHERE user_id = p_user $$;

-- Email behind a valid, unused setup token (to check the password policy against it)
CREATE FUNCTION auth_setup_token_email(p_token_hash bytea) RETURNS TABLE (email text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = erp, public AS $$
  SELECT u.email FROM setup_token t JOIN app_user u ON u.user_id = t.user_id
   WHERE t.token_hash = p_token_hash AND t.used_at IS NULL AND t.expires_at > now() $$;

DO $$ DECLARE f text; BEGIN
  FOREACH f IN ARRAY ARRAY['auth_find_user(text,text)', 'auth_find_user_email(uuid)', 'auth_setup_token_email(bytea)', 'auth_record_login(uuid,boolean,inet)',
     'auth_create_session(bytea,uuid,inet,text,integer)', 'auth_check_session(bytea,integer)',
     'auth_revoke_session(bytea)', 'auth_get_mfa(uuid)', 'auth_set_mfa(uuid,text,boolean)',
     'auth_session_mfa_passed(bytea)', 'auth_issue_setup_token(bytea,uuid,text,integer)',
     'auth_use_setup_token(bytea,text)']
  LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO erp_auth', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO erp_app', f);
  END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION user_needs_mfa(uuid) TO erp_auth, erp_app;

-- Pin search_path on every function in the schema (robust to callers' settings, and safe for SECURITY DEFINER)
DO $$ DECLARE f record; BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = 'erp' AND p.prokind = 'f' LOOP
    EXECUTE format('ALTER FUNCTION %s SET search_path = erp, public', f.sig);
  END LOOP;
END $$;

-- write_audit runs as its owner; erp_auth reaches audit tables only through it

COMMIT;
