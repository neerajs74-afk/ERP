-- Synthetic pilot tenant "ABG" (test datafeed only, not a real company). ERP-7.
-- Run as the migration owner after 0001_ledger_core.sql.
-- Fixed UUIDs so tests and API calls can name them.
SET search_path = erp, public;
BEGIN;
SELECT set_config('app.tenant_id', 'a0000000-0000-0000-0000-000000000001', true);

INSERT INTO tenant VALUES ('a0000000-0000-0000-0000-000000000001', 'ABG', 'AB Group (synthetic)', 'INR');

-- Addresses (invented)
INSERT INTO address (address_id, tenant_id, line1, line2, ward, taluka, district, city, state_code, country, pin) VALUES
 ('a1000000-0000-0000-0000-000000000001','a0000000-0000-0000-0000-000000000001','12 Test Industrial Estate','Kosi Road','Ward 4','Mathura','Mathura','Mathura','09','IN','281001'),
 ('a1000000-0000-0000-0000-000000000002','a0000000-0000-0000-0000-000000000001','Plot 7, Sample Business Park','Ring Road','Ward 11','Lucknow','Lucknow','Lucknow','09','IN','226010'),
 ('a1000000-0000-0000-0000-000000000003','a0000000-0000-0000-0000-000000000001','45 Example Industrial Area','Phase 2','Ward 38','Bengaluru North','Bengaluru Urban','Bengaluru','29','IN','560058'),
 ('a1000000-0000-0000-0000-000000000004','a0000000-0000-0000-0000-000000000001','9 Demo Market Yard','Gondal Road','Ward 13','Rajkot','Rajkot','Rajkot','24','IN','360004'),
 ('a1000000-0000-0000-0000-000000000005','a0000000-0000-0000-0000-000000000001','3 Placeholder Towers','Station Road','Ward 2','Rajkot','Rajkot','Rajkot','24','IN','360001'),
 ('a1000000-0000-0000-0000-000000000006','a0000000-0000-0000-0000-000000000001','1 Group House','Civil Lines','Ward 1','Mathura','Mathura','Mathura','09','IN','281001');
UPDATE tenant SET description = 'Synthetic test group for development and testing; not a real company',
       address_id = 'a1000000-0000-0000-0000-000000000006', contact_name = 'Test Group Office',
       contact_email = 'office@abg.test', contact_phone = '+91 565 000 0000', website = 'abg.test'
 WHERE tenant_id = 'a0000000-0000-0000-0000-000000000001';

INSERT INTO legal_entity (le_id, tenant_id, code, short_code, name, pan, jv_threshold_inr, cutover_date, entity_type, registration_no, tan,
                          incorporation_date, reg_address_id, corp_address_id, contact_name, contact_designation, contact_email, contact_phone) VALUES
 ('b0000000-0000-0000-0000-000000000001','a0000000-0000-0000-0000-000000000001','XYZL','XZ','XYZ Oils Ltd','XYZPL1234C', 500000, '2026-11-30', 'company', 'U10402UP2012PLC054321', 'LKNX12345A',
  '2012-06-14', 'a1000000-0000-0000-0000-000000000001', 'a1000000-0000-0000-0000-000000000002', 'Test Contact One', 'Company Secretary', 'cs@xyz.test', '+91 522 000 0001'),
 ('b0000000-0000-0000-0000-000000000002','a0000000-0000-0000-0000-000000000001','UVWL','UV','UVW Trading Ltd','UVWPL5678D', 500000, '2026-11-30', 'company', 'U51229GJ2015PLC087654', 'AHMU54321B',
  '2015-09-01', 'a1000000-0000-0000-0000-000000000005', NULL, 'Test Contact Two', 'Director', 'director@uvw.test', '+91 281 000 0002');

INSERT INTO business_place (bplace_id, tenant_id, le_id, code, gstin, name, sap_code, tds_section, address_id) VALUES
 ('c0000000-0000-0000-0000-000000000001','a0000000-0000-0000-0000-000000000001','b0000000-0000-0000-0000-000000000001','XYZ-UP','09XYZPL1234C1Z5','XYZ Mathura','XZ01','XZ01','a1000000-0000-0000-0000-000000000001'),
 ('c0000000-0000-0000-0000-000000000003','a0000000-0000-0000-0000-000000000001','b0000000-0000-0000-0000-000000000001','XYZ-KA','29XYZPL1234C1Z8','XYZ Peenya','XZ02','XZ02','a1000000-0000-0000-0000-000000000003'),
 ('c0000000-0000-0000-0000-000000000002','a0000000-0000-0000-0000-000000000001','b0000000-0000-0000-0000-000000000002','UVW-GJ','24UVWPL5678D1Z2','UVW Rajkot','UV01','UV01','a1000000-0000-0000-0000-000000000004');

-- Structured codes: plant = 2 digits + LE short code; one profit centre per plant = plant + segment + product group;
-- cost centre = profit centre + department + 2 digits. Head offices are plants of their own (function HOF).
INSERT INTO plant (plant_id, tenant_id, le_id, bplace_id, code, name, function, address_id, contact_name, contact_phone) VALUES
 ('c1000000-0000-0000-0000-000000000001','a0000000-0000-0000-0000-000000000001','b0000000-0000-0000-0000-000000000001','c0000000-0000-0000-0000-000000000001','01XZ','COF-Mathura','COF','a1000000-0000-0000-0000-000000000001','Plant Head (test)','+91 565 000 0011'),
 ('c1000000-0000-0000-0000-000000000002','a0000000-0000-0000-0000-000000000001','b0000000-0000-0000-0000-000000000001','c0000000-0000-0000-0000-000000000003','02XZ','PKG-Bengaluru','PKG','a1000000-0000-0000-0000-000000000003',NULL,NULL),
 ('c1000000-0000-0000-0000-000000000004','a0000000-0000-0000-0000-000000000001','b0000000-0000-0000-0000-000000000001','c0000000-0000-0000-0000-000000000001','03XZ','HOF-Mathura','HOF','a1000000-0000-0000-0000-000000000001',NULL,NULL),
 ('c1000000-0000-0000-0000-000000000003','a0000000-0000-0000-0000-000000000001','b0000000-0000-0000-0000-000000000002','c0000000-0000-0000-0000-000000000002','01UV','TRD-Rajkot','TRD','a1000000-0000-0000-0000-000000000004',NULL,NULL),
 ('c1000000-0000-0000-0000-000000000005','a0000000-0000-0000-0000-000000000001','b0000000-0000-0000-0000-000000000002','c0000000-0000-0000-0000-000000000002','02UV','HOF-Rajkot','HOF','a1000000-0000-0000-0000-000000000004',NULL,NULL);
INSERT INTO warehouse (warehouse_id, tenant_id, plant_id, code, name) VALUES
 ('c2000000-0000-0000-0000-000000000001','a0000000-0000-0000-0000-000000000001','c1000000-0000-0000-0000-000000000001','WHR-MTH-TKF','Mathura tank farm');
INSERT INTO storage_location (tenant_id, warehouse_id, code, name) VALUES
 ('a0000000-0000-0000-0000-000000000001','c2000000-0000-0000-0000-000000000001','TNK05','Tank 5'),
 ('a0000000-0000-0000-0000-000000000001','c2000000-0000-0000-0000-000000000001','OYD01','Open yard');

-- Segments = type of business; product groups = product lines (stated per group by the implementation in-charge)
INSERT INTO segment (segment_id, tenant_id, code, name, kind, description) VALUES
 ('d0000000-0000-0000-0000-000000000001','a0000000-0000-0000-0000-000000000001','P','Production & processing','unit','Crushing, refining and processing of oilseeds and oils'),
 ('d0000000-0000-0000-0000-000000000004','a0000000-0000-0000-0000-000000000001','K','Packaging','unit','Filling and packing of oils into consumer and bulk packs'),
 ('d0000000-0000-0000-0000-000000000002','a0000000-0000-0000-0000-000000000001','T','Trading','unit','Buying and selling of commodities without processing'),
 ('d0000000-0000-0000-0000-000000000003','a0000000-0000-0000-0000-000000000001','A','Admin','unit','Head office and shared administrative functions'),
 ('d0000000-0000-0000-0000-000000000011','a0000000-0000-0000-0000-000000000001','E','Edible oil','product','Edible oils, loose and packed'),
 ('d0000000-0000-0000-0000-000000000012','a0000000-0000-0000-0000-000000000001','A','Agri commodity','product','Oilseeds, meal and other agricultural commodities'),
 ('d0000000-0000-0000-0000-000000000013','a0000000-0000-0000-0000-000000000001','C','Common','product','Not tied to a product line');
INSERT INTO profit_centre (pc_id, tenant_id, segment_id, product_segment_id, plant_id, code, name, description) VALUES
 ('e0000000-0000-0000-0000-000000000001','a0000000-0000-0000-0000-000000000001','d0000000-0000-0000-0000-000000000001','d0000000-0000-0000-0000-000000000011','c1000000-0000-0000-0000-000000000001','01XZPE','COF-Mathura - production & processing, edible oil','Crushing and refining of edible oil at the Mathura plant.'),
 ('e0000000-0000-0000-0000-000000000005','a0000000-0000-0000-0000-000000000001','d0000000-0000-0000-0000-000000000004','d0000000-0000-0000-0000-000000000011','c1000000-0000-0000-0000-000000000002','02XZKE','PKG-Bengaluru - packaging, edible oil','Packing of edible oil into retail packs at Bengaluru.'),
 ('e0000000-0000-0000-0000-000000000003','a0000000-0000-0000-0000-000000000001','d0000000-0000-0000-0000-000000000003','d0000000-0000-0000-0000-000000000013','c1000000-0000-0000-0000-000000000004','03XZAC','HOF-Mathura - admin, common','Head-office administration and common costs of XYZ at Mathura.'),
 ('e0000000-0000-0000-0000-000000000002','a0000000-0000-0000-0000-000000000001','d0000000-0000-0000-0000-000000000002','d0000000-0000-0000-0000-000000000012','c1000000-0000-0000-0000-000000000003','01UVTA','TRD-Rajkot - trading, agri commodity','Agri commodity trading from the Rajkot desk.'),
 ('e0000000-0000-0000-0000-000000000004','a0000000-0000-0000-0000-000000000001','d0000000-0000-0000-0000-000000000003','d0000000-0000-0000-0000-000000000013','c1000000-0000-0000-0000-000000000005','02UVAC','HOF-Rajkot - admin, common','Head-office administration and common costs of UVW at Rajkot.');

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
 ('30000000-0000-0000-0000-000000000003','a0000000-0000-0000-0000-000000000001','fm@abg.test','Sunita Manager'),
 ('30000000-0000-0000-0000-000000000004','a0000000-0000-0000-0000-000000000001','fc@abg.test','Farhan Controller'),
 ('30000000-0000-0000-0000-000000000005','a0000000-0000-0000-0000-000000000001','admin@abg.test','Arjun Admin'),
 ('30000000-0000-0000-0000-000000000006','a0000000-0000-0000-0000-000000000001','mdm@abg.test','Meera MDM Manager'),
 ('30000000-0000-0000-0000-000000000007','a0000000-0000-0000-0000-000000000001','erpc@abg.test','Rohan ERP Controller');
INSERT INTO user_le_role SELECT 'a0000000-0000-0000-0000-000000000001', u.user_id, e.le_id, r.role
  FROM legal_entity e CROSS JOIN (VALUES
   ('30000000-0000-0000-0000-000000000001'::uuid,'accountant'), ('30000000-0000-0000-0000-000000000002','approver'),
   ('30000000-0000-0000-0000-000000000003','finance_manager'), ('30000000-0000-0000-0000-000000000004','finance_controller'),
   ('30000000-0000-0000-0000-000000000005','super_admin'), ('30000000-0000-0000-0000-000000000006','mdm_manager'),
   ('30000000-0000-0000-0000-000000000007','erp_controller')) r(uid, role)
  JOIN app_user u ON u.user_id = r.uid;

-- Rates (periodic, frozen per month). Group and local currency are both INR (decision 19 Dec 2026);
-- USD rates exist only for foreign-currency documents such as import bills.
INSERT INTO exchange_rate (tenant_id, rate_type, from_currency, to_currency, valid_from, rate, frozen) VALUES
 ('a0000000-0000-0000-0000-000000000001','M','USD','INR','2026-04-01',85.000000,true),
 ('a0000000-0000-0000-0000-000000000001','M','USD','INR','2026-12-01',85.500000,true);

-- FY 2026-27, migration period on cut-over date, December open for finance
SELECT create_fiscal_year('a0000000-0000-0000-0000-000000000001', le_id, 2026::smallint) FROM legal_entity;
INSERT INTO fiscal_period SELECT tenant_id, le_id, 2026, 0, 'migration', cutover_date, cutover_date FROM legal_entity;
INSERT INTO period_status (tenant_id, le_id, fiscal_year, period, role_group)
SELECT tenant_id, le_id, 2026, 0, g FROM legal_entity, unnest(enum_range(NULL::posting_role_group)) g;
UPDATE period_status SET is_open = true WHERE (period = 9 AND role_group = 'finance') OR (period = 0 AND role_group = 'close');
COMMIT;

-- Material group pairs (invented): numeric pairs 1 and 3, letter pairs 2 and 4; a pair is unique across positions
SELECT set_config('app.tenant_id', 'a0000000-0000-0000-0000-000000000001', false);
INSERT INTO code_value (tenant_id, scheme, position, code, name) VALUES
 ('a0000000-0000-0000-0000-000000000001','MATGRP',1,'01','Edible oil'), ('a0000000-0000-0000-0000-000000000001','MATGRP',1,'02','Oilseed'), ('a0000000-0000-0000-0000-000000000001','MATGRP',1,'03','Oil cake'),
 ('a0000000-0000-0000-0000-000000000001','MATGRP',2,'MU','Mustard'), ('a0000000-0000-0000-0000-000000000001','MATGRP',2,'SO','Soybean'), ('a0000000-0000-0000-0000-000000000001','MATGRP',2,'SU','Sunflower'),
 ('a0000000-0000-0000-0000-000000000001','MATGRP',3,'51','1 litre'), ('a0000000-0000-0000-0000-000000000001','MATGRP',3,'55','5 litre'), ('a0000000-0000-0000-0000-000000000001','MATGRP',3,'60','15 kg'), ('a0000000-0000-0000-0000-000000000001','MATGRP',3,'90','Bulk'),
 ('a0000000-0000-0000-0000-000000000001','MATGRP',4,'PB','Pouch'), ('a0000000-0000-0000-0000-000000000001','MATGRP',4,'PJ','PET jar'), ('a0000000-0000-0000-0000-000000000001','MATGRP',4,'TN','Tin'), ('a0000000-0000-0000-0000-000000000001','MATGRP',4,'TK','Tanker');
INSERT INTO material_group (tenant_id, code, name) VALUES
 ('a0000000-0000-0000-0000-000000000001','01MU51PB',''), ('a0000000-0000-0000-0000-000000000001','01MU60TN',''), ('a0000000-0000-0000-0000-000000000001','01SO55PJ',''), ('a0000000-0000-0000-0000-000000000001','02MU90TK',''), ('a0000000-0000-0000-0000-000000000001','03MU90TK','');

-- Materials (invented): seed, oil packs, cake; numbers drawn from each type's range
INSERT INTO material (tenant_id, code, material_type, mg_id, description, base_uom, hsn_code, net_weight, gross_weight, weight_uom, batch_managed, shelf_life_days)
SELECT 'a0000000-0000-0000-0000-000000000001', '', t, (SELECT mg_id FROM material_group WHERE code = g), d, u, h, nw, gw, wu, b, sl
  FROM (VALUES
   ('ZROH', '02MU90TK', 'Mustard seed', 'MT', '12075010', NULL::numeric, NULL::numeric, NULL, false, NULL::int),
   ('ZFRT', '01MU51PB', 'Kacchi ghani mustard oil 1 L pouch', 'EA', '15149120', 0.910, 0.935, 'KG', true, 270),
   ('ZFRT', '01MU60TN', 'Kacchi ghani mustard oil 15 kg tin', 'EA', '15149120', 15.000, 15.800, 'KG', true, 365),
   ('ZCOP', '03MU90TK', 'Mustard cake', 'MT', '23069010', NULL, NULL, NULL, false, NULL)
  ) v(t, g, d, u, h, nw, gw, wu, b, sl);
INSERT INTO material_uom (tenant_id, material_id, alt_uom, numerator)
SELECT tenant_id, material_id, 'CS', 12 FROM material WHERE description LIKE '%1 L pouch';
INSERT INTO material_plant (tenant_id, material_id, plant_id, price_control, standard_price, purchasing_group, mrp_type, reorder_point, procurement)
SELECT m.tenant_id, m.material_id, 'c1000000-0000-0000-0000-000000000001', 'V',
       CASE m.material_type WHEN 'ZFRT' THEN CASE WHEN m.description LIKE '%pouch' THEN 168 ELSE 2450 END WHEN 'ZCOP' THEN 28000 END,
       CASE m.material_type WHEN 'ZROH' THEN '101' END,
       CASE m.material_type WHEN 'ZROH' THEN 'VB' ELSE 'ND' END,
       CASE m.material_type WHEN 'ZROH' THEN 50 END,
       CASE m.material_type WHEN 'ZROH' THEN 'F' ELSE 'E' END
  FROM material m;

-- Cost centre catalogue (invented examples). A cost centre code reads nn cc s p d xx:
--   nn plant number, cc LE short code, s segment, p product group, d department letter, xx number;
--   the template (d + xx) carries the definition. Templates name the plant functions they suit (NULL = all).
-- "Suggested cost centres" for a plant = templates for its function and its departments.
INSERT INTO cc_template (tenant_id, letter, num, name, description, plant_functions) VALUES
 ('a0000000-0000-0000-0000-000000000001','A','01','General administration','Office running costs of the site: stationery, utilities of the office block, local admin staff.',NULL),
 ('a0000000-0000-0000-0000-000000000001','A','02','Security and housekeeping','Watch and ward, gate staff, cleaning and upkeep of plant premises.',ARRAY['COF','ROF','PPL','PKG','CNF']),
 ('a0000000-0000-0000-0000-000000000001','B','01','Production lines','Direct running of crushing, expelling and refining lines: line staff, power and consumables used on the lines.',ARRAY['COF','ROF','PPL']),
 ('a0000000-0000-0000-0000-000000000001','B','02','Quality control laboratory','Testing of seed, oil, cake and packed goods: lab staff, chemicals, instrument upkeep.',ARRAY['COF','ROF','PPL','PKG']),
 ('a0000000-0000-0000-0000-000000000001','B','03','Trade desk','Buying and selling of commodities: traders, brokerage handling, market information.',ARRAY['TRD']),
 ('a0000000-0000-0000-0000-000000000001','B','04','Plant maintenance','Mechanical and electrical upkeep of plant and machinery: maintenance staff, spares, contracts.',ARRAY['COF','ROF','PPL','PKG']),
 ('a0000000-0000-0000-0000-000000000001','D','01','Accounts','Book-keeping, payments, receivables and closing of the entity''s books.',ARRAY['HOF','TRD']),
 ('a0000000-0000-0000-0000-000000000001','D','02','Taxation and compliance','GST, TDS and income-tax work: returns, assessments, advisers.',ARRAY['HOF','ISD']),
 ('a0000000-0000-0000-0000-000000000001','D','03','Input service distribution','Receipt and distribution of common input services to GSTINs of the entity.',ARRAY['ISD']),
 ('a0000000-0000-0000-0000-000000000001','E','01','Human resources and payroll','Hiring, payroll, statutory labour compliance and staff welfare.',ARRAY['HOF']),
 ('a0000000-0000-0000-0000-000000000001','F','01','Information technology','Systems, licences, network and IT support for the entity.',ARRAY['HOF']),
 ('a0000000-0000-0000-0000-000000000001','G','01','Legal and secretarial','Company secretarial work, contracts, litigation and licences.',ARRAY['HOF']),
 ('a0000000-0000-0000-0000-000000000001','H','01','Inward logistics and weighbridge','Gate entry, weighbridge, unloading and inward freight handling.',ARRAY['COF','ROF','PPL','PKG','CNF','TRD']),
 ('a0000000-0000-0000-0000-000000000001','H','02','Stores','Receiving, storing and issuing of materials, spares and packing material.',ARRAY['COF','ROF','PPL','PKG','CNF']),
 ('a0000000-0000-0000-0000-000000000001','H','03','Warehouse and dispatch','Storage of finished goods and dispatch to customers and depots.',ARRAY['CNF','PKG']),
 ('a0000000-0000-0000-0000-000000000001','I','01','Management office','Directors'' and senior management office costs.',ARRAY['HOF']),
 ('a0000000-0000-0000-0000-000000000001','J','01','Marketing and brand','Brand building, advertising, trade promotions.',ARRAY['HOF']),
 ('a0000000-0000-0000-0000-000000000001','K','01','Filling and packing lines','Filling oil into pouches, jars, tins and bulk packs: line staff and packing consumables.',ARRAY['PKG','ROF']),
 ('a0000000-0000-0000-0000-000000000001','O','01','Sales office','Sales team, distributor management and order booking.',ARRAY['TRD','CNF','HOF']);

-- Departments each plant has (suggestions come only from these)
INSERT INTO plant_department (tenant_id, plant_id, letter)
SELECT 'a0000000-0000-0000-0000-000000000001', p.plant_id, x FROM plant p, unnest(CASE p.code
    WHEN '01XZ' THEN ARRAY['A','B','H']          -- crushing plant
    WHEN '02XZ' THEN ARRAY['A','B','H','K']      -- packaging plant
    WHEN '03XZ' THEN ARRAY['A','D','E','F','G','I','J']  -- head office
    WHEN '01UV' THEN ARRAY['A','B','D','H','O']  -- trading desk
    WHEN '02UV' THEN ARRAY['A','D','E','O']      -- head office
  END) x;

-- First cost centres: allocations of catalogue entries (name and definition come from the catalogue)
INSERT INTO cost_centre (cc_id, tenant_id, le_id, pc_id, code, name) VALUES
 ('f0000000-0000-0000-0000-000000000001','a0000000-0000-0000-0000-000000000001','b0000000-0000-0000-0000-000000000001','e0000000-0000-0000-0000-000000000003','03XZACA01','Admin office'),
 ('f0000000-0000-0000-0000-000000000002','a0000000-0000-0000-0000-000000000001','b0000000-0000-0000-0000-000000000001','e0000000-0000-0000-0000-000000000001','01XZPEB01','Kolhu lines'),
 ('f0000000-0000-0000-0000-000000000003','a0000000-0000-0000-0000-000000000001','b0000000-0000-0000-0000-000000000002','e0000000-0000-0000-0000-000000000002','01UVTAB03','Trade desk'),
 ('f0000000-0000-0000-0000-000000000004','a0000000-0000-0000-0000-000000000001','b0000000-0000-0000-0000-000000000002','e0000000-0000-0000-0000-000000000004','02UVACA01','Admin office');

-- Group departments (functional areas): definitions, and which legal entities may use them.
UPDATE cc_department SET description = CASE letter
    WHEN 'A' THEN 'Running the site and the office: administration, security, housekeeping.'
    WHEN 'B' THEN 'Core operations of the plant or desk: production lines, laboratory, maintenance, trading.'
    WHEN 'C' THEN 'Corporate social responsibility spend and programmes.'
    WHEN 'D' THEN 'Accounting, treasury, taxation and statutory compliance.'
    WHEN 'E' THEN 'People: hiring, payroll, training, welfare.'
    WHEN 'F' THEN 'Systems, licences, networks and IT support.'
    WHEN 'G' THEN 'Company secretarial, legal, contracts and licences.'
    WHEN 'H' THEN 'Inward and outward logistics, weighbridge, stores and warehousing.'
    WHEN 'I' THEN 'Directors and senior management.'
    WHEN 'J' THEN 'Brand, advertising and trade promotion.'
    WHEN 'K' THEN 'Filling and packing of finished goods.'
    WHEN 'O' THEN 'Sales team, distributors and order booking.' END
 WHERE tenant_id = 'a0000000-0000-0000-0000-000000000001';
-- UVW Trading is a trading company: the group withholds manufacturing, packaging, IT, legal, management, marketing and CSR
DELETE FROM le_department WHERE le_id = 'b0000000-0000-0000-0000-000000000002' AND letter IN ('C','F','G','I','J','K');

-- Every profit centre has at least one active cost centre. More cost centres from the catalogue, chosen per plant
-- (the rest stay as suggestions on the plant); each department ticked on a plant has one. Packaging plant 02XZ had none.
INSERT INTO cost_centre (tenant_id, le_id, pc_id, code, name, description, dept_letter, template_num)
SELECT pc.tenant_id, pl.le_id, pc.pc_id, s.code, s.name, s.description, s.letter, s.num
  FROM profit_centre pc JOIN plant pl USING (plant_id), cc_suggestions(pc.pc_id) s
 WHERE NOT s.already
   AND (pc.code, s.letter || s.num) IN (('02XZKE','A01'), ('02XZKE','K01'), ('02XZKE','H02'), ('02XZKE','B02'),
                                       ('01XZPE','A01'), ('01XZPE','H01'),
                                       ('03XZAC','D01'), ('03XZAC','E01'), ('03XZAC','F01'), ('03XZAC','G01'), ('03XZAC','I01'), ('03XZAC','J01'),
                                       ('01UVTA','D01'), ('01UVTA','A01'), ('01UVTA','H01'), ('01UVTA','O01'),
                                       ('02UVAC','D01'), ('02UVAC','E01'), ('02UVAC','O01'));

-- A plant can run several lines of business: the Mathura crushing plant also trades agri commodities
-- (second profit centre 01XZTA; 01XZPE stays primary).
INSERT INTO profit_centre (tenant_id, segment_id, product_segment_id, plant_id, code, name, description)
SELECT p.tenant_id, (SELECT segment_id FROM segment WHERE kind = 'unit' AND code = 'T'), (SELECT segment_id FROM segment WHERE kind = 'product' AND code = 'A'),
       p.plant_id, '01XZTA', 'COF-Mathura - trading, agri commodity', 'Seed and commodity trading run from the Mathura plant.'
  FROM plant p WHERE p.code = '01XZ';
-- A plant-specific catalogue entry: the kolhu lines exist only at Mathura
INSERT INTO cc_template (tenant_id, letter, num, name, description, plant_functions) VALUES
 ('a0000000-0000-0000-0000-000000000001','B','05','Kolhu lines','Kolhu (traditional expeller) lines at the Mathura crushing plant: line staff, power, consumables.',ARRAY['COF']);
INSERT INTO cc_template_plant (tenant_id, letter, num, plant_id)
SELECT tenant_id, 'B', '05', plant_id FROM plant WHERE code = '01XZ';
INSERT INTO cost_centre (tenant_id, le_id, pc_id, code, name)
SELECT pc.tenant_id, pl.le_id, pc.pc_id, pc.code || x, x FROM profit_centre pc JOIN plant pl USING (plant_id), unnest(ARRAY['B03']) x WHERE pc.code = '01XZTA'
UNION ALL
SELECT pc.tenant_id, pl.le_id, pc.pc_id, pc.code || 'B05', 'B05' FROM profit_centre pc JOIN plant pl USING (plant_id) WHERE pc.code = '01XZPE';
