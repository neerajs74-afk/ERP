-- Smoke test for 0007: material types and number ranges, material, units, plant extension.
-- Run after 0001-0007 and seed/0001_synthetic_abg.sql. Runs as erp_app (RLS active).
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
CREATE FUNCTION pg_temp.mg(c text) RETURNS uuid LANGUAGE sql AS $$ SELECT mg_id FROM erp.material_group WHERE code = c $$;
CREATE FUNCTION pg_temp.mat(c text) RETURNS uuid LANGUAGE sql AS $$ SELECT material_id FROM erp.material WHERE code = c $$;

SET ROLE erp_app;
SELECT set_config('app.tenant_id', 'a0000000-0000-0000-0000-000000000001', false);
SELECT set_config('app.user_id', '30000000-0000-0000-0000-000000000004', false);
\set P1 '''c1000000-0000-0000-0000-000000000001'''
\set P3 '''c1000000-0000-0000-0000-000000000003'''

-- ---------------------------------------------------------------- types and numbering
SELECT pg_temp.check('Eleven default material types', (SELECT count(*) FROM material_type) = 11, (SELECT string_agg(code, ',' ORDER BY code) FROM material_type));
SELECT pg_temp.check('Seed materials numbered from their ranges',
  (SELECT string_agg(code, ',' ORDER BY code) FROM material) = '1000000000,1700000000,2000000000,2000000001', 'ZROH 10.., ZCOP 17.., ZFRT 20..');
INSERT INTO material (tenant_id, code, material_type, mg_id, description, base_uom) VALUES (current_tenant(), '', 'ZFRT', pg_temp.mg('01SO55PJ'), 'Soybean oil 5 L jar', 'EA');
SELECT pg_temp.check('Next internal number follows on', EXISTS (SELECT 1 FROM material WHERE code = '2000000002'), '2000000002');
INSERT INTO material (tenant_id, code, material_type, mg_id, description, base_uom) VALUES (current_tenant(), '2000000100', 'ZFRT', pg_temp.mg('01SO55PJ'), 'Soybean oil 5 L jar (export)', 'EA');
SELECT pg_temp.check('A given number inside the range moves the counter past it', (SELECT next_number FROM material_type WHERE code = 'ZFRT') = 2000000101, '2000000101');
SELECT pg_temp.expect_error('A given number outside the range is refused',
  format($q$INSERT INTO erp.material (tenant_id, code, material_type, mg_id, description, base_uom) VALUES (erp.current_tenant(), '1000000999', 'ZFRT', %L, 'x oil', 'EA')$q$, pg_temp.mg('01SO55PJ')), 'ERP-MAT-035');
SELECT pg_temp.expect_error('Material numbers have 10 digits',
  format($q$INSERT INTO erp.material (tenant_id, code, material_type, mg_id, description, base_uom) VALUES (erp.current_tenant(), 'OIL-1', 'ZFRT', %L, 'x oil', 'EA')$q$, pg_temp.mg('01SO55PJ')), 'ERP-MAT-034');
SELECT pg_temp.expect_error('Ranges may not overlap',
  $q$INSERT INTO erp.material_type (tenant_id, code, name, range_from, range_to, next_number, price_control, valuation_class) VALUES (erp.current_tenant(), 'ZTRD', 'Trading goods', 2050000000, 2150000000, 2050000000, 'V', '3100')$q$, 'ERP-MAT-020');
INSERT INTO material_type (tenant_id, code, name, range_from, range_to, next_number, price_control, valuation_class, can_sell)
VALUES (current_tenant(), 'ZTRD', 'Trading goods', 2100000000, 2199999999, 2100000000, 'V', '3100', true);
SELECT pg_temp.check('A new type with its own range is accepted', EXISTS (SELECT 1 FROM material_type WHERE code = 'ZTRD'), 'ZTRD 21..');
SELECT pg_temp.expect_error('The counter never goes back',
  $q$UPDATE erp.material_type SET next_number = 2000000001 WHERE code = 'ZFRT'$q$, 'ERP-MAT-021');
SELECT pg_temp.expect_error('Price control fixed once materials use the type',
  $q$UPDATE erp.material_type SET price_control = 'V' WHERE code = 'ZFRT'$q$, 'ERP-MAT-023');
UPDATE material_type SET range_to = 2100000001, next_number = 2100000000 WHERE code = 'ZTRD';
INSERT INTO material (tenant_id, code, material_type, mg_id, description, base_uom) VALUES (current_tenant(), '', 'ZTRD', pg_temp.mg('01SO55PJ'), 'Traded soybean oil A', 'EA');
INSERT INTO material (tenant_id, code, material_type, mg_id, description, base_uom) VALUES (current_tenant(), '', 'ZTRD', pg_temp.mg('01SO55PJ'), 'Traded soybean oil B', 'EA');
SELECT pg_temp.expect_error('Exhausted range refuses further numbers',
  format($q$INSERT INTO erp.material (tenant_id, code, material_type, mg_id, description, base_uom) VALUES (erp.current_tenant(), '', 'ZTRD', %L, 'Traded soybean oil C', 'EA')$q$, pg_temp.mg('01SO55PJ')), 'ERP-MAT-033');

-- ---------------------------------------------------------------- material data
SELECT pg_temp.expect_error('HSN has 4, 6 or 8 digits',
  format($q$INSERT INTO erp.material (tenant_id, code, material_type, mg_id, description, base_uom, hsn_code) VALUES (erp.current_tenant(), '', 'ZROH', %L, 'Seed x', 'MT', '12075')$q$, pg_temp.mg('02MU90TK')), 'material_hsn_code_check');
SELECT pg_temp.expect_error('Weight unit must be a mass',
  format($q$INSERT INTO erp.material (tenant_id, code, material_type, mg_id, description, base_uom, net_weight, weight_uom) VALUES (erp.current_tenant(), '', 'ZFRT', %L, 'Oil x', 'EA', 1, 'L')$q$, pg_temp.mg('01SO55PJ')), 'ERP-MAT-037');
SELECT pg_temp.expect_error('Shelf life needs batch management',
  format($q$INSERT INTO erp.material (tenant_id, code, material_type, mg_id, description, base_uom, shelf_life_days) VALUES (erp.current_tenant(), '', 'ZFRT', %L, 'Oil y', 'EA', 180)$q$, pg_temp.mg('01SO55PJ')), 'material_check');
SELECT pg_temp.expect_error('Material number cannot be changed',
  $q$UPDATE erp.material SET code = '2000000099' WHERE code = '2000000000'$q$, 'ERP-MAT-030');
SELECT pg_temp.expect_error('Material type fixed once extended to a plant',
  $q$UPDATE erp.material SET material_type = 'ZSFG' WHERE code = '2000000000'$q$, 'ERP-MAT-031');

-- ---------------------------------------------------------------- units
SELECT pg_temp.check('1 case of pouches = 12 each', to_base_qty(pg_temp.mat('2000000000'), 3, 'CS') = 36, '3 CS = 36 EA');
SELECT pg_temp.check('Kg converts to tonnes for seed', to_base_qty(pg_temp.mat('1000000000'), 2500, 'KG') = 2.5, '2500 KG = 2.5 MT');
SELECT pg_temp.check('Quintal converts to tonnes', to_base_qty(pg_temp.mat('1000000000'), 30, 'QTL') = 3, '30 QTL = 3 MT');
SELECT pg_temp.expect_error('No conversion without an alternative unit',
  format('SELECT erp.to_base_qty(%L, 1, ''KG'')', pg_temp.mat('2000000000')), 'ERP-MAT-041');
INSERT INTO material_uom (tenant_id, material_id, alt_uom, numerator, denominator) VALUES (current_tenant(), pg_temp.mat('2000000000'), 'KG', 1, 0.910);
SELECT pg_temp.check('Alternative unit by weight', round(to_base_qty(pg_temp.mat('2000000000'), 9.1, 'KG'), 3) = 10, '9.1 KG = 10 EA');
SELECT pg_temp.expect_error('Base unit cannot be an alternative unit',
  format($q$INSERT INTO erp.material_uom (tenant_id, material_id, alt_uom, numerator) VALUES (erp.current_tenant(), %L, 'EA', 1)$q$, pg_temp.mat('2000000000')), 'ERP-MAT-040');
SELECT pg_temp.expect_error('Base unit fixed once extended',
  $q$UPDATE erp.material SET base_uom = 'PC' WHERE code = '2000000000'$q$, 'ERP-MAT-032');

-- ---------------------------------------------------------------- plant extension
INSERT INTO material_plant (tenant_id, material_id, plant_id, price_control, procurement) VALUES (current_tenant(), pg_temp.mat('2000000002'), :P1, 'V', 'E');
SELECT pg_temp.check('Price control taken from the type, not the request',
  (SELECT price_control FROM material_plant WHERE material_id = pg_temp.mat('2000000002')) = 'S', 'S for ZFRT');
SELECT pg_temp.check('Missing standard price is listed', EXISTS (SELECT 1 FROM v_material_plant_gaps WHERE material = '2000000002'), 'gap listed');
SELECT pg_temp.expect_error('Price control cannot be changed per plant',
  format($q$UPDATE erp.material_plant SET price_control = 'V' WHERE material_id = %L$q$, pg_temp.mat('2000000002')), 'ERP-MAT-050');
SELECT pg_temp.expect_error('Moving average price is not set by hand',
  format($q$UPDATE erp.material_plant SET moving_avg_price = 10 WHERE material_id = %L$q$, pg_temp.mat('1000000000')), 'ERP-MAT-055');
SELECT pg_temp.expect_error('Finished goods cannot be bought',
  format($q$INSERT INTO erp.material_plant (tenant_id, material_id, plant_id, price_control, procurement) VALUES (erp.current_tenant(), %L, %L, 'S', 'F')$q$, pg_temp.mat('2000000002'), :P3), 'ERP-MAT-053');
SELECT pg_temp.expect_error('Raw material cannot be produced',
  format($q$INSERT INTO erp.material_plant (tenant_id, material_id, plant_id, price_control, procurement) VALUES (erp.current_tenant(), %L, %L, 'V', 'E')$q$, pg_temp.mat('1000000000'), :P3), 'ERP-MAT-052');
SELECT pg_temp.expect_error('Default storage location must be in the plant',
  format($q$INSERT INTO erp.material_plant (tenant_id, material_id, plant_id, price_control, default_sloc) VALUES (erp.current_tenant(), %L, %L, 'V', 'TNK05')$q$, pg_temp.mat('1000000000'), :P3), 'ERP-MAT-054');
UPDATE material_plant SET default_sloc = 'OYD01' WHERE material_id = pg_temp.mat('1000000000') AND plant_id = :P1;
SELECT pg_temp.check('Storage location of the plant accepted', (SELECT default_sloc FROM material_plant WHERE material_id = pg_temp.mat('1000000000')) = 'OYD01', 'OYD01');
SELECT pg_temp.expect_error('Reorder point needed for reorder-point planning',
  format($q$UPDATE erp.material_plant SET reorder_point = NULL WHERE material_id = %L$q$, pg_temp.mat('1000000000')), 'material_plant_check');
INSERT INTO material (tenant_id, code, material_type, mg_id, description, base_uom) VALUES (current_tenant(), '', 'ZNVM', pg_temp.mg('02MU90TK'), 'Sample seed bags', 'EA');
SELECT pg_temp.expect_error('Non-valuated materials carry no price',
  format($q$INSERT INTO erp.material_plant (tenant_id, material_id, plant_id, price_control, standard_price) VALUES (erp.current_tenant(), %L, %L, 'V', 5)$q$, pg_temp.mat('1500000000'), :P1), 'ERP-MAT-051');

SELECT pg_temp.check('Audit chain intact', verify_audit_chain(current_tenant()) IS NULL, (SELECT count(*) || ' events' FROM audit_event));

RESET ROLE;
\echo
SELECT n, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result, test, left(detail, 80) AS detail FROM results ORDER BY n;
SELECT count(*) FILTER (WHERE ok) || ' of ' || count(*) || ' checks pass' AS summary FROM results;
