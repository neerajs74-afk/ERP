import { execSync } from 'child_process';
import path from 'path';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';

const PGHOST = process.env.PGHOST ?? '/tmp/pgt';
const PGPORT = process.env.PGPORT ?? '5433';
const DB = 'erp_mat_test';
const root = path.resolve(__dirname, '../..');
const psql = (args: string) =>
  execSync(`psql -h ${PGHOST} -p ${PGPORT} -U postgres -v ON_ERROR_STOP=1 -q -tA ${args}`, { stdio: 'pipe' }).toString().trim();
const T = 'a0000000-0000-0000-0000-000000000001';
const U = { maker: '30000000-0000-0000-0000-000000000001', fc: '30000000-0000-0000-0000-000000000004' };
const as = (u: string) => ({ 'x-tenant-id': T, 'x-user-id': u });

let app: INestApplication;
beforeAll(async () => {
  psql(`-c "DROP DATABASE IF EXISTS ${DB} WITH (FORCE)" -c "CREATE DATABASE ${DB}"`);
  for (const f of ['migrations/0001_ledger_core.sql', 'migrations/0002_auth.sql', 'migrations/0003_permissions_numbering_evidence.sql',
                   'migrations/0004_gst_series_ob_acceptance.sql', 'migrations/0005_org_coding_segments_cc_templates.sql',
                   'migrations/0006_structured_periods_material_group.sql', 'migrations/0007_material_master.sql', 'migrations/0008_org_master_details.sql', 'migrations/0009_pin_state_check.sql', 'migrations/0010_cost_centre_definitions.sql', 'migrations/0011_group_departments.sql', 'seed/0001_synthetic_abg.sql']) {
    psql(`-d ${DB} -f ${root}/db/${f}`);
  }
  Object.assign(process.env, { DATABASE_URL: `postgres://erp_app@/${DB}?host=${PGHOST}&port=${PGPORT}`, AUTH_MODE: 'dev', MAIL_PROVIDER: 'none' });
  const { createApp } = await import('../src/app');
  app = await createApp();
  await app.init();
}, 60000);
afterAll(async () => { await app?.close(); });

describe('Material group code scheme', () => {
  const http = () => request(app.getHttpServer());

  it('shows the four positions with their pairs', async () => {
    const r = await http().get('/api/v1/materials/code-schemes/MATGRP').set(as(U.maker)).expect(200);
    expect(r.body.dimensions.map((d: any) => `${d.position}:${d.char_class}:${d.name}`))
      .toEqual(['1:numeric:Material group', '2:letter:Base material', '3:numeric:Packing size', '4:letter:Packing type']);
    expect(r.body.dimensions[1].values.map((v: any) => v.code)).toEqual(['MU', 'SO', 'SU']);
  });

  it('decodes a code pair by pair and explains a misplaced pair', async () => {
    const r = await http().get('/api/v1/materials/code-schemes/MATGRP/decode?code=01su55pj').set(as(U.maker)).expect(200);
    expect(r.body.map((p: any) => p.pair_name)).toEqual(['Edible oil', 'Sunflower', '5 litre', 'PET jar']);
    const bad = await http().get('/api/v1/materials/code-schemes/MATGRP/decode?code=55SU01PJ').set(as(U.maker)).expect(422);
    expect(bad.body.code).toBe('ERP-MAT-008');
  });

  it('keeps every pair in one table', async () => {
    await http().post('/api/v1/materials/code-schemes/MATGRP/values').set(as(U.maker)).send({ position: 3, code: '52', name: '2 litre' }).expect(403);
    const clash = await http().post('/api/v1/materials/code-schemes/MATGRP/values').set(as(U.fc)).send({ position: 3, code: '02', name: '2 kg' }).expect(422);
    expect(clash.body.code).toBe('ERP-MAT-011');
    const wrong = await http().post('/api/v1/materials/code-schemes/MATGRP/values').set(as(U.fc)).send({ position: 2, code: '52', name: 'x' }).expect(422);
    expect(wrong.body.code).toBe('ERP-MAT-002');
    await http().post('/api/v1/materials/code-schemes/MATGRP/values').set(as(U.fc)).send({ position: 3, code: '52', name: '2 litre' }).expect(201);
  });

  it('creates material groups named from their pairs', async () => {
    const g = await http().post('/api/v1/materials/groups').set(as(U.fc)).send({ code: '01su52pb' }).expect(201);
    expect(g.body).toMatchObject({ code: '01SU52PB', name: 'Edible oil / Sunflower / 2 litre / Pouch' });
    const dup = await http().post('/api/v1/materials/groups').set(as(U.fc)).send({ code: '01SU52PB' }).expect(422);
    expect(dup.body.code).toBe('ERP-DB-23505');
    await http().put('/api/v1/materials/code-schemes/MATGRP/values/PB').set(as(U.fc)).send({ active: false }).expect(200);
    const inactive = await http().post('/api/v1/materials/groups').set(as(U.fc)).send({ code: '01MU55PB' }).expect(422);
    expect(inactive.body.code).toBe('ERP-MAT-009');
    const list = await http().get('/api/v1/materials/groups').set(as(U.maker)).expect(200);
    expect(list.body).toHaveLength(6);
  });

  it('adds a fifth position as a numeric table', async () => {
    const d = await http().post('/api/v1/materials/code-schemes/MATGRP/dimensions').set(as(U.fc)).send({ name: 'Brand' }).expect(201);
    expect(d.body).toMatchObject({ position: 5, char_class: 'numeric' });
  });
});

describe('Posting periods by account type', () => {
  const http = () => request(app.getHttpServer());
  it('closes vendors only, shows the entry, and removes it again', async () => {
    await http().post('/api/v1/periods/XYZL/2026/9').set(as(U.fc)).send({ roleGroup: 'finance', open: false, accountType: 'K' }).expect(201);
    const p = await http().get('/api/v1/periods/XYZL/2026').set(as(U.maker)).expect(200);
    const dec = p.body.find((r: any) => r.period === 9);
    expect(dec.open.finance).toBe(true);
    expect(dec.entries.finance).toEqual({ K: false });
    await http().delete('/api/v1/periods/XYZL/2026/9/finance/K').set(as(U.maker)).expect(422);
    await http().delete('/api/v1/periods/XYZL/2026/9/finance/K').set(as(U.fc)).expect(200);
    const after = await http().get('/api/v1/periods/XYZL/2026').set(as(U.maker)).expect(200);
    expect(after.body.find((r: any) => r.period === 9).entries).toEqual({});
    await http().delete('/api/v1/periods/XYZL/2026/9/finance/X').set(as(U.fc)).expect(400);
  });
});

describe('Material master', () => {
  const http = () => request(app.getHttpServer());

  it('lists the eleven types with ranges and price control', async () => {
    const r = await http().get('/api/v1/materials/types').set(as(U.maker)).expect(200);
    expect(r.body).toHaveLength(11);
    expect(r.body.find((t: any) => t.code === 'ZFRT')).toMatchObject({ range_from: '2000000000', price_control: 'S', valuation_class: '7920', materials: 2 });
    expect(r.body.find((t: any) => t.code === 'ZNVM').valuated).toBe(false);
  });

  it('creates a material with the next number of its type and shows it', async () => {
    await http().post('/api/v1/materials/materials').set(as(U.maker))
      .send({ materialType: 'ZFRT', materialGroup: '01SO55PJ', description: 'Soybean oil 5 L jar', baseUom: 'EA' }).expect(403);
    const bad = await http().post('/api/v1/materials/materials').set(as(U.fc))
      .send({ materialType: 'ZFRT', materialGroup: '01SO55PJ', description: 'Soybean oil 5 L jar', baseUom: 'EA', hsnCode: '15079' }).expect(400);
    expect(bad.body.code).toBe('ERP-REQ-001');
    const m = await http().post('/api/v1/materials/materials').set(as(U.fc))
      .send({ materialType: 'ZFRT', materialGroup: '01so55pj', description: 'Soybean oil 5 L jar', baseUom: 'ea', hsnCode: '15079010',
              netWeight: 4.6, grossWeight: 4.85, weightUom: 'kg', batchManaged: true, shelfLifeDays: 270 }).expect(201);
    expect(m.body.code).toBe('2000000002');
    const got = await http().get('/api/v1/materials/materials/2000000002').set(as(U.maker)).expect(200);
    expect(got.body).toMatchObject({ material_type: 'ZFRT', type_price_control: 'S', material_group: '01SO55PJ', base_uom: 'EA', weight_uom: 'KG' });
  });

  it('refuses numbers outside the type range', async () => {
    const r = await http().post('/api/v1/materials/materials').set(as(U.fc))
      .send({ code: '1000000500', materialType: 'ZFRT', materialGroup: '01SO55PJ', description: 'Oil', baseUom: 'EA' }).expect(422);
    expect(r.body.code).toBe('ERP-MAT-035');
  });

  it('adds an alternative unit and extends to a plant with the type price control', async () => {
    await http().post('/api/v1/materials/materials/2000000002/uoms').set(as(U.fc)).send({ altUom: 'CS', numerator: 4 }).expect(201);
    const ext = await http().post('/api/v1/materials/materials/2000000002/plants').set(as(U.fc))
      .send({ plant: '02XZ', procurement: 'E' }).expect(201);
    expect(ext.body.price_control).toBe('S');
    let got = await http().get('/api/v1/materials/materials/2000000002').set(as(U.maker)).expect(200);
    expect(got.body.uoms).toEqual([{ alt_uom: 'CS', numerator: '4.000', denominator: '1.000' }]);
    expect(got.body.plants[0]).toMatchObject({ plant: '02XZ', needs_standard_price: true });
    await http().post('/api/v1/materials/materials/2000000002/plants').set(as(U.fc)).send({ plant: '02XZ', standardPrice: 690 }).expect(201);
    got = await http().get('/api/v1/materials/materials/2000000002').set(as(U.maker)).expect(200);
    expect(got.body.plants[0]).toMatchObject({ standard_price: '690.0000', needs_standard_price: false });
    const buy = await http().post('/api/v1/materials/materials/2000000002/plants').set(as(U.fc)).send({ plant: '01UV', procurement: 'F' }).expect(422);
    expect(buy.body.code).toBe('ERP-MAT-053');
  });

  it('searches by number, text and group; blocks a material', async () => {
    const q = await http().get('/api/v1/materials/materials?q=mustard').set(as(U.maker)).expect(200);
    expect(q.body.map((m: any) => m.code)).toEqual(['1000000000', '1700000000', '2000000000', '2000000001']);
    const g = await http().get('/api/v1/materials/materials?q=01MU').set(as(U.maker)).expect(200);
    expect(g.body.map((m: any) => m.code)).toEqual(['2000000000', '2000000001']);
    await http().put('/api/v1/materials/materials/2000000002').set(as(U.fc)).send({ blocked: true }).expect(200);
    const t = await http().get('/api/v1/materials/materials?type=ZFRT').set(as(U.maker)).expect(200);
    expect(t.body.find((m: any) => m.code === '2000000002').blocked).toBe(true);
    await http().get('/api/v1/materials/materials/9999999999').set(as(U.maker)).expect(404);
  });
});
