-- 0012  Audit writer lock-down (ERP-24)
--   * write_audit was executable by everyone, including the app login, so a caller could add invented
--     events to the hash chain. Execute is now limited to two roles:
--       erp_system  a new non-login role that owns the audit trigger and the business functions that
--                   record events. It has exactly the app login's privileges (by membership) plus
--                   write_audit, and it is subject to row-level security like the app login.
--       erp_auth    the sign-in role; its sign-in functions already run as erp_auth.
--   * those functions now run as their owner (SECURITY DEFINER). Their behaviour is unchanged, because
--     the owner holds the same privileges the app login held, and RLS still applies.
--   * trigger functions cannot be called directly, so trigger-written events can only come from real changes.
--   * nobody else can create objects in the erp schema or in public.
SET search_path = erp, public;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'erp_system') THEN
    CREATE ROLE erp_system NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB;
  END IF;
END $$;
GRANT erp_app TO erp_system;
GRANT USAGE, CREATE ON SCHEMA erp TO erp_system;   -- CREATE is needed to own functions; erp_system cannot log in

REVOKE EXECUTE ON FUNCTION write_audit(uuid, text, text, text, jsonb, jsonb) FROM PUBLIC, erp_app;
GRANT  EXECUTE ON FUNCTION write_audit(uuid, text, text, text, jsonb, jsonb) TO erp_system, erp_auth;

DO $$ DECLARE f record; BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig
             FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = 'erp'
              AND p.proname IN ('trg_audit', 'trg_evidence_audit', 'sod_enforce',
                                'lock_migration', 'accept_migration', 'reset_migration') LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO erp_system', f.sig);
    EXECUTE format('ALTER FUNCTION %s SECURITY DEFINER', f.sig);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO erp_app, erp_auth', f.sig);
  END LOOP;
END $$;

REVOKE CREATE ON SCHEMA erp FROM PUBLIC;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;

-- The API recorded "setup link emailed" by calling write_audit itself. It now calls this narrow function,
-- which checks its inputs and can record only that one event.
CREATE FUNCTION record_setup_link_emailed(p_user uuid, p_provider text, p_purpose text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = erp, public AS $$
BEGIN
  IF p_purpose NOT IN ('invite', 'reset') OR p_provider !~ '^[a-z0-9_-]{1,40}$' THEN
    RAISE EXCEPTION 'ERP-AUD-002: invalid setup-link mail record';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM app_user WHERE user_id = p_user AND tenant_id = current_tenant()) THEN
    RAISE EXCEPTION 'ERP-AUD-002: unknown user for this tenant';
  END IF;
  PERFORM write_audit(current_tenant(), 'auth', p_user::text, 'setup_link_emailed', NULL,
                      jsonb_build_object('provider', p_provider, 'purpose', p_purpose));
END $$;
ALTER FUNCTION record_setup_link_emailed(uuid, text, text) OWNER TO erp_system;
REVOKE ALL ON FUNCTION record_setup_link_emailed(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION record_setup_link_emailed(uuid, text, text) TO erp_app;
