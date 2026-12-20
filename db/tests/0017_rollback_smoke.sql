-- Smoke test for 0017: nothing is deleted or switched off while children depend on it; key edits locked.
-- Run after all migrations and seed/0001_synthetic_abg.sql. Runs as erp_app (RLS active).
\set ON_ERROR_STOP 1
SET search_path = erp, public;
SET client_min_messages = warning;
CREATE TEMP TABLE results (n serial, test text, ok boolean, detail text);
GRANT ALL ON results TO erp_app; GRANT ALL ON SEQUENCE results_n_seq TO erp_app;
CREATE FUNCTION pg_temp.expect_error(p_test text, p_sql text, p_code text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN EXECUTE p_sql; INSERT INTO results (test, ok, detail) VALUES (p_test, false, 'no error raised');
  EXCEPTION WHEN OTHERS THEN INSERT INTO results (test, ok, detail) VALUES (p_test, SQLERRM LIKE '%' || p_code || '%', SQLERRM); END;
END $$;
CREATE FUNCTION pg_temp.check(p_test text, p_ok boolean, p_detail text) RETURNS void LANGUAGE sql AS
$$ INSERT INTO results (test, ok, detail) VALUES (p_test, coalesce(p_ok, false), p_detail) $$;

SET ROLE erp_app;
SELECT set_config('app.tenant_id', 'a0000000-0000-0000-0000-000000000001', false);
SELECT set_config('app.user_id', '30000000-0000-0000-0000-000000000004', false);

SELECT set_config('app.user_id', '30000000-0000-0000-0000-000000000005', false);   -- super admin (master.manage)

-- impact preview
SELECT pg_temp.check('Delete impact of a plant lists its profit centres as blockers and its ticks as going with it',
  (SELECT string_agg(kind || '=' || effect, ', ' ORDER BY effect, kind) FROM org_impact('plant', '01XZ', 'delete'))
    = 'material plant extensions=blocks, plant-specific catalogue entries=blocks, profit centres=blocks, department ticks=with',
  (SELECT string_agg(kind || '=' || effect, ', ' ORDER BY effect, kind) FROM org_impact('plant', '01XZ', 'delete')));
SELECT pg_temp.check('Deactivation impact of a plant lists the children that go with it',
  (SELECT codes FROM org_impact('plant', '01XZ', 'deactivate') WHERE kind = 'profit centres') = '01XZPE, 01XZTA', '01XZPE, 01XZTA');
SELECT pg_temp.check('A catalogue entry in use is blocked by its allocations',
  (SELECT codes FROM org_impact('catalogue_entry', 'B05', 'delete') WHERE effect = 'blocks') = '01XZPEB05', '01XZPEB05');

SELECT pg_temp.check('A segment is blocked by the profit centres that use it',
  (SELECT codes FROM org_impact('segment', 'T', 'delete')) = '01UVTA, 01XZTA', (SELECT codes FROM org_impact('segment', 'T', 'delete')));

-- delete refused while children exist
SELECT set_config('app.user_id', '30000000-0000-0000-0000-000000000006', false);   -- ERP MDM Manager
SELECT pg_temp.expect_error('A legal entity with GSTINs, plants and roles cannot be deleted',
  $$SELECT erp.request_md_change('legal_entity', 'UVWL', 'delete', 'Test request')$$, 'ERP-ORG-030: roll back first: 1 GSTINs (UVW-GJ)');
SELECT set_config('app.user_id', '30000000-0000-0000-0000-000000000005', false);
RESET ROLE; SET ROLE erp_system;
SELECT pg_temp.expect_error('A plant named on a plant-specific entry cannot vanish from it',
  $$DELETE FROM erp.plant WHERE code = '01XZ'$$, 'foreign key');
RESET ROLE; SET ROLE erp_app;

-- deactivation flows down, reactivation does not
UPDATE business_place SET active = false WHERE code = 'UVW-GJ';
SELECT pg_temp.check('Deactivating a GSTIN deactivates its plants, their profit centres and cost centres',
  NOT EXISTS (SELECT 1 FROM plant WHERE code IN ('01UV', '02UV') AND active)
  AND NOT EXISTS (SELECT 1 FROM profit_centre WHERE code IN ('01UVTA', '02UVAC') AND NOT blocked)
  AND NOT EXISTS (SELECT 1 FROM cost_centre WHERE code LIKE '0_UV%' AND NOT blocked), 'all below inactive');
UPDATE business_place SET active = true WHERE code = 'UVW-GJ';
SELECT pg_temp.check('Reactivating the GSTIN leaves the children for you to reactivate',
  NOT EXISTS (SELECT 1 FROM plant WHERE code IN ('01UV', '02UV') AND active), 'still inactive');
UPDATE plant SET active = true WHERE code IN ('01UV', '02UV');
UPDATE profit_centre SET blocked = false WHERE code IN ('01UVTA', '02UVAC');
UPDATE cost_centre SET blocked = false WHERE code LIKE '0_UV%';
SELECT pg_temp.expect_error('A product group used by active profit centres cannot be deactivated',
  $$UPDATE erp.segment SET active = false WHERE kind = 'product' AND code = 'E'$$, 'ERP-ORG-047');

-- key edits
SELECT pg_temp.expect_error('Legal entity short code is fixed while it has plants',
  $$UPDATE erp.legal_entity SET short_code = 'XQ' WHERE code = 'XYZL'$$, 'ERP-ORG-048');
SELECT pg_temp.expect_error('Legal entity PAN is fixed while it has GSTINs',
  $$UPDATE erp.legal_entity SET pan = 'AAAAA9999A' WHERE code = 'XYZL'$$, 'ERP-ORG-049');
UPDATE legal_entity SET name = name || ' ' WHERE code = 'XYZL';
SELECT pg_temp.check('Other details stay editable', (SELECT name LIKE '% ' FROM legal_entity WHERE code = 'XYZL'), 'name changed');
SELECT pg_temp.check('Audit chain intact', verify_audit_chain(current_tenant()) IS NULL, (SELECT count(*) || ' events' FROM audit_event));
RESET ROLE;
\echo
SELECT n, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result, test, left(detail, 90) AS detail FROM results ORDER BY n;
SELECT count(*) FILTER (WHERE ok) || ' of ' || count(*) || ' checks pass' AS summary FROM results;
