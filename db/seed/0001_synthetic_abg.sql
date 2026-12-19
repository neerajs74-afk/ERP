-- Synthetic pilot tenant "ABG" (test datafeed only, not a real company). ERP-7.
-- Run as the migration owner after 0001_ledger_core.sql.
-- Fixed UUIDs so tests and API calls can name them.
SET search_path = erp, public;
BEGIN;
SELECT set_config('app.tenant_id', 'a0000000-0000-0000-0000-000000000001', true);

INSERT INTO tenant VALUES ('a0000000-0000-0000-0000-000000000001', 'ABG', 'AB Group (synthetic)', 'USD');

INSERT INTO legal_entity (le_id, tenant_id, code, name, pan, jv_threshold_inr, cutover_date) VALUES
 ('b0000000-0000-0000-0000-000000000001','a0000000-0000-0000-0000-000000000001','XYZL','XYZ Oils Ltd','XYZPL1234C', 500000, '2026-11-30'),
 ('b0000000-0000-0000-0000-000000000002','a0000000-0000-0000-0000-000000000001','UVWL','UVW Trading Ltd','UVWPL5678D', 500000, '2026-11-30');

INSERT INTO business_place (bplace_id, tenant_id, le_id, code, gstin, name) VALUES
 ('c0000000-0000-0000-0000-000000000001','a0000000-0000-0000-0000-000000000001','b0000000-0000-0000-0000-000000000001','XYZ-UP','09XYZPL1234C1Z5','XYZ Mathura'),
 ('c0000000-0000-0000-0000-000000000003','a0000000-0000-0000-0000-000000000001','b0000000-0000-0000-0000-000000000001','XYZ-KA','29XYZPL1234C1Z8','XYZ Peenya'),
 ('c0000000-0000-0000-0000-000000000002','a0000000-0000-0000-0000-000000000001','b0000000-0000-0000-0000-000000000002','UVW-GJ','24UVWPL5678D1Z2','UVW Rajkot');

INSERT INTO plant (plant_id, tenant_id, le_id, bplace_id, code, name) VALUES
 ('c1000000-0000-0000-0000-000000000001','a0000000-0000-0000-0000-000000000001','b0000000-0000-0000-0000-000000000001','c0000000-0000-0000-0000-000000000001','PPL-MTH','Mathura crushing plant'),
 ('c1000000-0000-0000-0000-000000000002','a0000000-0000-0000-0000-000000000001','b0000000-0000-0000-0000-000000000001','c0000000-0000-0000-0000-000000000003','PPL-PEENYA','Peenya packaging plant');
INSERT INTO warehouse (warehouse_id, tenant_id, plant_id, code, name) VALUES
 ('c2000000-0000-0000-0000-000000000001','a0000000-0000-0000-0000-000000000001','c1000000-0000-0000-0000-000000000001','WHR-MTH-TKF','Mathura tank farm');
INSERT INTO storage_location (tenant_id, warehouse_id, code, name) VALUES
 ('a0000000-0000-0000-0000-000000000001','c2000000-0000-0000-0000-000000000001','TNK05','Tank 5'),
 ('a0000000-0000-0000-0000-000000000001','c2000000-0000-0000-0000-000000000001','OYD01','Open yard');

INSERT INTO segment (segment_id, tenant_id, code, name) VALUES
 ('d0000000-0000-0000-0000-000000000001','a0000000-0000-0000-0000-000000000001','PROD','Production & Processing'),
 ('d0000000-0000-0000-0000-000000000002','a0000000-0000-0000-0000-000000000001','TRAD','Trading'),
 ('d0000000-0000-0000-0000-000000000003','a0000000-0000-0000-0000-000000000001','ADMN','Admin');
INSERT INTO profit_centre (pc_id, tenant_id, segment_id, code, name) VALUES
 ('e0000000-0000-0000-0000-000000000001','a0000000-0000-0000-0000-000000000001','d0000000-0000-0000-0000-000000000001','PE','Production & Processing - Edible Oil'),
 ('e0000000-0000-0000-0000-000000000002','a0000000-0000-0000-0000-000000000001','d0000000-0000-0000-0000-000000000002','TA','Trading - Agri Commodity'),
 ('e0000000-0000-0000-0000-000000000003','a0000000-0000-0000-0000-000000000001','d0000000-0000-0000-0000-000000000003','AC','Admin - Common');
INSERT INTO profit_centre_le
SELECT 'a0000000-0000-0000-0000-000000000001', pc_id, le_id FROM profit_centre, legal_entity
 WHERE (profit_centre.code, legal_entity.code) IN (('PE','XYZL'),('AC','XYZL'),('TA','UVWL'),('AC','UVWL'));
INSERT INTO cost_centre (cc_id, tenant_id, le_id, pc_id, code, name) VALUES
 ('f0000000-0000-0000-0000-000000000001','a0000000-0000-0000-0000-000000000001','b0000000-0000-0000-0000-000000000001','e0000000-0000-0000-0000-000000000003','ADMIN','Admin office'),
 ('f0000000-0000-0000-0000-000000000002','a0000000-0000-0000-0000-000000000001','b0000000-0000-0000-0000-000000000001','e0000000-0000-0000-0000-000000000001','KOLHU','Kolhu lines'),
 ('f0000000-0000-0000-0000-000000000003','a0000000-0000-0000-0000-000000000001','b0000000-0000-0000-0000-000000000002','e0000000-0000-0000-0000-000000000002','TRDESK','Trade desk');

-- Chart of accounts (group-wide) and LE extensions
INSERT INTO gl_account (tenant_id, code, name, acct_type) VALUES
 ('a0000000-0000-0000-0000-000000000001','100100','Bank - HDFC current','asset'),
 ('a0000000-0000-0000-0000-000000000001','100200','Cash in hand','asset'),
 ('a0000000-0000-0000-0000-000000000001','110100','Customers control','asset'),
 ('a0000000-0000-0000-0000-000000000001','120100','Inventory - raw materials','asset'),
 ('a0000000-0000-0000-0000-000000000001','200100','Vendors control','liability'),
 ('a0000000-0000-0000-0000-000000000001','210100','Statutory dues payable','liability'),
 ('a0000000-0000-0000-0000-000000000001','300100','Share capital','equity'),
 ('a0000000-0000-0000-0000-000000000001','300900','Retained earnings','equity'),
 ('a0000000-0000-0000-0000-000000000001','400100','Sales - edible oil','income'),
 ('a0000000-0000-0000-0000-000000000001','400200','Sales - agri commodity','income'),
 ('a0000000-0000-0000-0000-000000000001','500100','Rent','expense'),
 ('a0000000-0000-0000-0000-000000000001','500200','Freight inward','expense'),
 ('a0000000-0000-0000-0000-000000000001','500300','Bank charges','expense'),
 ('a0000000-0000-0000-0000-000000000001','999999','Opening balance clearing','equity');
INSERT INTO gl_account_le (tenant_id, account_id, le_id, recon, open_item_mgmt, is_ob_clearing)
SELECT a.tenant_id, a.account_id, e.le_id,
       CASE a.code WHEN '110100' THEN 'customer'::recon_type WHEN '200100' THEN 'vendor' ELSE 'none' END,
       a.code IN ('110100','200100'), a.code = '999999'
  FROM gl_account a CROSS JOIN legal_entity e;
UPDATE legal_entity SET retained_earnings_acct = (SELECT account_id FROM gl_account WHERE code = '300900');

-- Business partners
INSERT INTO business_partner (tenant_id, code, name, pan, msme_category) VALUES
 ('a0000000-0000-0000-0000-000000000001','V0001','Shree Krishna Transport','SKTPA1111A','micro'),
 ('a0000000-0000-0000-0000-000000000001','V0002','Braj Mustard Growers FPO','BMGPA2222B','small'),
 ('a0000000-0000-0000-0000-000000000001','C0001','Mathura Retail Mart','MRMPA3333C',NULL),
 ('a0000000-0000-0000-0000-000000000001','B0001','Gokul Agri Traders','GATPA4444D',NULL);   -- both roles
INSERT INTO bp_gstin SELECT tenant_id, bp_id, g FROM business_partner,
 LATERAL (VALUES ('09' || pan || '1Z' || CASE code WHEN 'V0001' THEN '3' WHEN 'V0002' THEN '4' WHEN 'C0001' THEN '5' ELSE '6' END)) v(g);
INSERT INTO bp_le_role (tenant_id, bp_id, le_id, role, recon_account, payment_terms, credit_limit)
SELECT p.tenant_id, p.bp_id, e.le_id, r.role::bp_role,
       (SELECT account_id FROM gl_account WHERE code = CASE r.role WHEN 'vendor' THEN '200100' ELSE '110100' END),
       CASE r.role WHEN 'vendor' THEN 'N45' ELSE 'N30' END,
       CASE r.role WHEN 'customer' THEN 2500000 END
  FROM business_partner p CROSS JOIN legal_entity e
  JOIN (VALUES ('V0001','vendor'),('V0002','vendor'),('C0001','customer'),('B0001','vendor'),('B0001','customer')) r(code, role)
    ON r.code = p.code;

-- Users (one per role) with roles in both LEs
INSERT INTO app_user (user_id, tenant_id, email, display_name) VALUES
 ('30000000-0000-0000-0000-000000000001','a0000000-0000-0000-0000-000000000001','maker@abg.test','Asha Maker'),
 ('30000000-0000-0000-0000-000000000002','a0000000-0000-0000-0000-000000000001','checker@abg.test','Chetan Checker'),
 ('30000000-0000-0000-0000-000000000003','a0000000-0000-0000-0000-000000000001','senior@abg.test','Sunita Senior'),
 ('30000000-0000-0000-0000-000000000004','a0000000-0000-0000-0000-000000000001','fc@abg.test','Farhan Controller'),
 ('30000000-0000-0000-0000-000000000005','a0000000-0000-0000-0000-000000000001','admin@abg.test','Arjun Admin');
INSERT INTO user_le_role SELECT 'a0000000-0000-0000-0000-000000000001', u.user_id, e.le_id, r.role::app_role
  FROM legal_entity e CROSS JOIN (VALUES
   ('30000000-0000-0000-0000-000000000001'::uuid,'accountant'), ('30000000-0000-0000-0000-000000000002','approver'),
   ('30000000-0000-0000-0000-000000000003','senior_approver'), ('30000000-0000-0000-0000-000000000004','finance_controller'),
   ('30000000-0000-0000-0000-000000000005','super_admin')) r(uid, role)
  JOIN app_user u ON u.user_id = r.uid;

-- Rates (periodic, frozen per month)
INSERT INTO exchange_rate (tenant_id, rate_type, from_currency, to_currency, valid_from, rate, frozen) VALUES
 ('a0000000-0000-0000-0000-000000000001','M','INR','USD','2026-04-01',0.011765,true),
 ('a0000000-0000-0000-0000-000000000001','M','USD','INR','2026-04-01',85.000000,true),
 ('a0000000-0000-0000-0000-000000000001','M','INR','USD','2026-12-01',0.011696,true),
 ('a0000000-0000-0000-0000-000000000001','M','USD','INR','2026-12-01',85.500000,true);

-- FY 2026-27, migration period on cut-over date, December open for finance
SELECT create_fiscal_year('a0000000-0000-0000-0000-000000000001', le_id, 2026::smallint) FROM legal_entity;
INSERT INTO fiscal_period SELECT tenant_id, le_id, 2026, 0, 'migration', cutover_date, cutover_date FROM legal_entity;
INSERT INTO period_status (tenant_id, le_id, fiscal_year, period, role_group)
SELECT tenant_id, le_id, 2026, 0, g FROM legal_entity, unnest(enum_range(NULL::posting_role_group)) g;
UPDATE period_status SET is_open = true WHERE (period = 9 AND role_group = 'finance') OR (period = 0 AND role_group = 'close');
COMMIT;
