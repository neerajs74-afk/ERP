import { execSync } from 'child_process';
import path from 'path';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';

const PGHOST = process.env.PGHOST ?? '/tmp/pgt';
const PGPORT = process.env.PGPORT ?? '5433';
const DB = 'erp_org_test';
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
                   'migrations/0004_gst_series_ob_acceptance.sql', 'migrations/0005_org_coding_segments_cc_templates.sql', 'migrations/0006_structured_periods_material_group.sql', 'migrations/0007_material_master.sql', 'migrations/0008_org_master_details.sql', 'migrations/0009_pin_state_check.sql', 'seed/0001_synthetic_abg.sql']) {
    psql(`-d ${DB} -f ${root}/db/${f}`);
  }
  Object.assign(process.env, { DATABASE_URL: `postgres://erp_app@/${DB}?host=${PGHOST}&port=${PGPORT}`, AUTH_MODE: 'dev', MAIL_PROVIDER: 'none' });
  const { createApp } = await import('../src/app');
  app = await createApp();
  await app.init();
}, 60000);
afterAll(async () => { await app?.close(); });

describe('Organisation structure and cost centre catalogue', () => {
  const http = () => request(app.getHttpServer());

  it('shows the structured organisation', async () => {
    const r = await http().get('/api/v1/org/structure').set(as(U.maker)).expect(200);
    expect(r.body.structuredCodes).toBe(true);
    expect(r.body.legalEntities.map((l: any) => [l.code, l.short_code])).toEqual([['UVWL', 'UV'], ['XYZL', 'XZ']]);
    expect(r.body.plants.find((p: any) => p.code === '01XZ')).toMatchObject({ business_place: 'XYZ-UP', function: 'COF' });
    expect(r.body.segments.filter((s: any) => s.kind === 'product').map((s: any) => s.code)).toEqual(['A', 'C', 'E']);
    const ac = r.body.profitCentres.find((p: any) => p.code === '03XZAC');
    expect(ac).toMatchObject({ unit_segment: 'A', product_segment: 'C', plant: '03XZ', legal_entities: ['XYZL'] });
    expect(r.body.plantFunctions.COF).toBeDefined();
  });

  it('lists the default departments and lets master-data owners add templates', async () => {
    const cat = await http().get('/api/v1/org/cc-catalogue').set(as(U.maker)).expect(200);
    expect(cat.body.departments).toHaveLength(12);
    await http().post('/api/v1/org/cc-catalogue/templates').set(as(U.maker)).send({ letter: 'A', num: '01', name: 'General admin' }).expect(403);
    await http().post('/api/v1/org/cc-catalogue/templates').set(as(U.fc)).send({ letter: 'A', num: '1', name: 'x' }).expect(400);
    await http().post('/api/v1/org/cc-catalogue/templates').set(as(U.fc)).send({ letter: 'A', num: '01', name: 'General admin' }).expect(201);
    await http().post('/api/v1/org/cc-catalogue/templates').set(as(U.fc)).send({ letter: 'D', num: '01', name: 'Accounts', unitSegments: ['P'] }).expect(201);
    await http().post('/api/v1/org/cc-catalogue/templates').set(as(U.fc)).send({ letter: 'J', num: '01', name: 'Trade marketing', unitSegments: ['T'] }).expect(201);
  });

  it('generates cost centres from the catalogue for a profit centre', async () => {
    const r = await http().post('/api/v1/org/profit-centres/01XZPE/cost-centres/generate').set(as(U.fc)).expect(201);
    expect(r.body.created).toBe(7);   // A01 A02 B02 B04 D01 H01 H02; B01 exists already
    const cc = await http().get('/api/v1/org/cost-centres?pc=01XZPE').set(as(U.maker)).expect(200);
    expect(cc.body.map((c: any) => c.code)).toEqual(['01XZPEA01', '01XZPEA02', '01XZPEB01', '01XZPEB02', '01XZPEB04', '01XZPED01', '01XZPEH01', '01XZPEH02']);
    expect(cc.body.find((c: any) => c.code === '01XZPED01').department).toBe('Finance & accounts');
    const again = await http().post('/api/v1/org/profit-centres/01XZPE/cost-centres/generate').set(as(U.fc)).expect(201);
    expect(again.body.created).toBe(0);
  });

  it('refuses generation without master.manage and for unknown profit centres', async () => {
    const denied = await http().post('/api/v1/org/profit-centres/01XZPE/cost-centres/generate').set(as(U.maker)).expect(422);
    expect(denied.body.code).toBe('ERP-ORG-015');
    await http().post('/api/v1/org/profit-centres/NOPE/cost-centres/generate').set(as(U.fc)).expect(404);
  });
});
