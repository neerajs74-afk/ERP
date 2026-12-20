import { execSync } from 'child_process';
import path from 'path';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';

const PGHOST = process.env.PGHOST ?? '/tmp/pgt';
const PGPORT = process.env.PGPORT ?? '5433';
const DB = 'erp_orgadmin_test';
const root = path.resolve(__dirname, '../..');
const psql = (args: string) =>
  execSync(`psql -h ${PGHOST} -p ${PGPORT} -U postgres -v ON_ERROR_STOP=1 -q -tA ${args}`, { stdio: 'pipe' }).toString().trim();
const T = 'a0000000-0000-0000-0000-000000000001';
const U = { maker: '30000000-0000-0000-0000-000000000001', fc: '30000000-0000-0000-0000-000000000004',
            mdm: '30000000-0000-0000-0000-000000000006', ctl: '30000000-0000-0000-0000-000000000007' };
const as = (u: string) => ({ 'x-tenant-id': T, 'x-user-id': u });
const addr = (state: string, pin: string) => ({ line1: '5 Test Lane', ward: 'Ward 3', taluka: 'Test Taluka', district: 'Test District', city: 'Test City', stateCode: state, pin });

let app: INestApplication;
beforeAll(async () => {
  psql(`-c "DROP DATABASE IF EXISTS ${DB} WITH (FORCE)" -c "CREATE DATABASE ${DB}"`);
  const files = execSync(`ls ${root}/db/migrations/*.sql`).toString().trim().split('\n');
  for (const f of [...files, `${root}/db/seed/0001_synthetic_abg.sql`]) psql(`-d ${DB} -f ${f}`);
  Object.assign(process.env, { DATABASE_URL: `postgres://erp_app@/${DB}?host=${PGHOST}&port=${PGPORT}`, AUTH_MODE: 'dev', MAIL_PROVIDER: 'none' });
  const { createApp } = await import('../src/app');
  app = await createApp();
  await app.init();
}, 60000);
afterAll(async () => { await app?.close(); });

describe('Organisation masters: add, change, activate, delete', () => {
  const http = () => request(app.getHttpServer());
/** Deletion is a request by the ERP MDM Manager, approved by the ERP Controller (0018). */
async function del(path: string) {
  const r = await http().delete(path).set(as(U.mdm)).send({ reason: 'No longer needed (test)' }).expect(200);
  expect(r.body).toMatchObject({ requested: true });
  const a = await http().post(`/api/v1/mdm/requests/${r.body.request.id}/approve`).set(as(U.ctl)).send({}).expect(201);
  expect(a.body.status).toBe('approved');
  return a.body;
}
async function delRefused(path: string) {
  return http().delete(path).set(as(U.mdm)).send({ reason: 'No longer needed (test)' }).expect(422);
}

  it('shows full details', async () => {
    const r = await http().get('/api/v1/org/details').set(as(U.maker)).expect(200);
    expect(r.body.group).toMatchObject({ code: 'ABG', contact_email: 'office@abg.test' });
    const xyz = r.body.legalEntities.find((e: any) => e.code === 'XYZL');
    expect(xyz).toMatchObject({ registration_no: 'U10402UP2012PLC054321', tan: 'LKNX12345A', active: true });
    expect(xyz.reg_address).toMatchObject({ district: 'Mathura', stateCode: '09', pin: '281001' });
    expect(r.body.plants.find((p: any) => p.code === '03XZ')).toMatchObject({ function: 'HOF', profit_centre: '03XZAC' });
    expect(r.body.segments.find((s: any) => s.code === 'E' && s.kind === 'product').description).toMatch(/Edible oils/);
    const states = await http().get('/api/v1/org/states').set(as(U.maker)).expect(200);
    expect(states.body.find((s: any) => s.code === '09').name).toBe('Uttar Pradesh');
  });

  it('edits the group', async () => {
    await http().put('/api/v1/org/group').set(as(U.maker)).send({ name: 'x y' }).expect(403);
    await http().put('/api/v1/org/group').set(as(U.fc))
      .send({ name: 'AB Group (synthetic)', description: 'Test group', contactEmail: 'hq@abg.test', address: addr('09', '281001') }).expect(200);
    const r = await http().get('/api/v1/org/details').set(as(U.maker)).expect(200);
    expect(r.body.group).toMatchObject({ contact_email: 'hq@abg.test', description: 'Test group' });
    expect(r.body.group.address.taluka).toBe('Test Taluka');
  });

  it('adds a legal entity with details, its fiscal year, then deletes it', async () => {
    const bad = await http().post('/api/v1/org/legal-entities').set(as(U.fc))
      .send({ code: 'NEWL', shortCode: 'NW', name: 'New Entity Ltd', pan: 'NEWPL9999N', registrationNo: 'U12345UP2020PLC12345' }).expect(422);
    expect(bad.body.code).toBe('ERP-DB-23514');
    const ok = await http().post('/api/v1/org/legal-entities').set(as(U.fc))
      .send({ code: 'NEWL', shortCode: 'NW', name: 'New Entity Ltd', pan: 'NEWPL9999N', registrationNo: 'U10402UP2020PLC123456',
              tan: 'LKNN11111N', regAddress: addr('09', '281001'), corpAddress: null, contactName: 'Test Person', contactEmail: 'a@new.test' }).expect(201);
    expect(ok.body.code).toBe('NEWL');
    const per = await http().get(`/api/v1/periods/NEWL/${ok.body.fiscalYear}`).set(as(U.fc)).expect(200);
    expect(per.body).toHaveLength(16);
    await http().put('/api/v1/org/legal-entities/NEWL').set(as(U.fc))
      .send({ shortCode: 'NW', name: 'New Entity Limited', pan: 'NEWPL9999N', corpAddress: addr('07', '110001') }).expect(200);
    let d = await http().get('/api/v1/org/details').set(as(U.maker)).expect(200);
    expect(d.body.legalEntities.find((e: any) => e.code === 'NEWL')).toMatchObject({ name: 'New Entity Limited', corp_address: { stateCode: '07' } });
    await del('/api/v1/org/legal-entities/NEWL');
    d = await http().get('/api/v1/org/details').set(as(U.maker)).expect(200);
    expect(d.body.legalEntities.map((e: any) => e.code)).toEqual(['UVWL', 'XYZL']);
    const used = await delRefused('/api/v1/org/legal-entities/XYZL');
    expect(used.body.code).toBe('ERP-ORG-030');
  });

  it('adds a GSTIN and a plant, and refuses an address in another state', async () => {
    const wrong = await http().post('/api/v1/org/business-places').set(as(U.fc))
      .send({ code: 'XYZ-MH', le: 'XYZL', gstin: '27XYZPL1234C1Z3', name: 'XYZ Mumbai', address: addr('09', '281001') }).expect(422);
    expect(wrong.body.code).toBe('ERP-ORG-020');
    await http().post('/api/v1/org/business-places').set(as(U.fc))
      .send({ code: 'XYZ-MH', le: 'XYZL', gstin: '27XYZPL1234C1Z3', name: 'XYZ Mumbai', sapCode: 'XZ03', address: addr('27', '400001') }).expect(201);
    const code = await http().post('/api/v1/org/plants').set(as(U.fc))
      .send({ number: '4', le: 'XYZL', businessPlace: 'XYZ-MH', name: 'Mumbai depot', function: 'CNF' }).expect(400);
    expect(code.body.code).toBe('ERP-REQ-001');
    const pin = await http().post('/api/v1/org/plants').set(as(U.fc))
      .send({ number: '04', le: 'XYZL', businessPlace: 'XYZ-MH', name: 'CNF-Mumbai', function: 'CNF', address: addr('27', '281001') }).expect(422);
    expect(pin.body.code).toBe('ERP-ORG-029');
    expect(pin.body.message).toMatch(/belongs to Uttar Pradesh, not to Maharashtra/);
    await http().post('/api/v1/org/plants').set(as(U.fc))
      .send({ number: '04', le: 'XYZL', businessPlace: 'XYZ-MH', name: 'CNF-Mumbai', function: 'CNF', address: addr('27', '400001') }).expect(201);
    const both = await http().post('/api/v1/org/plants').set(as(U.fc))
      .send({ number: '05', le: 'XYZL', businessPlace: 'XYZ-MH', name: 'TRD-Mumbai', function: 'TRD', segment: 'T', productGroup: 'A', address: addr('27', '400001') }).expect(201);
    expect(both.body).toEqual({ code: '05XZ', profitCentre: '05XZTA' });
    const half = await http().put('/api/v1/org/plants/05XZ').set(as(U.fc)).send({ name: 'TRD-Mumbai', function: 'TRD', segment: 'P' }).expect(422);
    expect(half.body.code).toBe('ERP-ORG-032');
    const moved = await http().put('/api/v1/org/plants/05XZ').set(as(U.fc)).send({ name: 'TRD-Mumbai', function: 'TRD', segment: 'P', productGroup: 'A' }).expect(200);
    expect(moved.body.profitCentre).toBe('05XZPA');
    await del('/api/v1/org/profit-centres/05XZPA');
    await del('/api/v1/org/plants/05XZ');
  });

  it('adds a segment and product group, and several profit centres per plant with one primary', async () => {
    await http().post('/api/v1/org/segments/unit').set(as(U.fc)).send({ code: 'C', name: 'C&F', description: 'Carrying and forwarding of finished goods' }).expect(201);
    await http().post('/api/v1/org/segments/product').set(as(U.fc)).send({ code: 'F', name: 'FMCG', description: 'Packaged consumer goods' }).expect(201);
    const pc = await http().post('/api/v1/org/profit-centres').set(as(U.fc))
      .send({ plant: '04XZ', segment: 'C', productGroup: 'E', name: 'Mumbai depot - C&F, edible oil', description: 'Depot forwarding of edible oil' }).expect(201);
    expect(pc.body.code).toBe('04XZCE');
    // a second line of business at the same plant
    await http().post('/api/v1/org/profit-centres').set(as(U.fc))
      .send({ plant: '04XZ', segment: 'C', productGroup: 'F', name: 'Mumbai depot - C&F, FMCG', description: 'Depot forwarding of FMCG' }).expect(201);
    const twice = await http().post('/api/v1/org/profit-centres').set(as(U.fc))
      .send({ plant: '04XZ', segment: 'C', productGroup: 'F', name: 'again', description: 'Depot forwarding of FMCG' }).expect(422);
    expect(twice.body.code).toBe('ERP-DB-23505');
    let d = await http().get('/api/v1/org/details').set(as(U.maker)).expect(200);
    expect(d.body.plants.find((p: any) => p.code === '04XZ')).toMatchObject({ profit_centre: '04XZCE', profit_centres: ['04XZCE', '04XZCF'] });
    await http().post('/api/v1/org/profit-centres/04XZCF/primary').set(as(U.fc)).expect(201);
    d = await http().get('/api/v1/org/details').set(as(U.maker)).expect(200);
    expect(d.body.plants.find((p: any) => p.code === '04XZ').profit_centre).toBe('04XZCF');
    expect(d.body.profitCentres.filter((p: any) => p.plant === '04XZ').map((p: any) => [p.code, p.is_primary])).toEqual([['04XZCE', false], ['04XZCF', true]]);
    await del('/api/v1/org/profit-centres/04XZCE');
    await http().post('/api/v1/org/cost-centres').set(as(U.fc)).send({ profitCentre: '04XZCF', entries: ['H01'] }).expect(201);
    const busy = await http().put('/api/v1/org/profit-centres/04XZCF').set(as(U.fc))
      .send({ segment: 'C', productGroup: 'E', name: 'back', description: 'Back to edible oil' }).expect(422);
    expect(busy.body.code).toBe('ERP-ORG-025');
  });

  it('keeps departments under group control and gives them to legal entities', async () => {
    let d = await http().get('/api/v1/org/details').set(as(U.maker)).expect(200);
    expect(d.body.departments.find((x: any) => x.letter === 'K').legal_entities).toEqual(['XYZL']);
    await http().post('/api/v1/org/departments').set(as(U.fc)).send({ letter: 'P', name: 'Procurement', description: 'Buying of materials and services' }).expect(201);
    await http().put('/api/v1/org/departments-order').set(as(U.fc)).send({ letters: ['P', 'A', 'B'] }).expect(200);
    for (const [num, name] of [['01', 'Procurement desk'], ['02', 'Second desk']]) {
      await http().post('/api/v1/org/cc-catalogue/templates').set(as(U.fc)).send({ letter: 'P', num, name, description: `${name} for buying` }).expect(201);
    }
    d = await http().get('/api/v1/org/details').set(as(U.maker)).expect(200);
    expect(d.body.departments[0]).toMatchObject({ letter: 'P', name: 'Procurement', legal_entities: [] });
    const notGiven = await http().post('/api/v1/org/cost-centres').set(as(U.fc)).send({ profitCentre: '01UVTA', department: 'K', num: '05', name: 'Packing at Rajkot' }).expect(422);
    expect(notGiven.body.code).toBe('ERP-ORG-034');
    await http().put('/api/v1/org/legal-entities/UVWL/departments').set(as(U.fc)).send({ letters: ['A', 'B', 'D', 'E', 'H', 'O', 'P'] }).expect(200);
    await http().post('/api/v1/org/cost-centres').set(as(U.fc)).send({ profitCentre: '01UVTA', entries: ['P01'] }).expect(201);
    const busy = await http().put('/api/v1/org/legal-entities/UVWL/departments').set(as(U.fc)).send({ letters: ['A', 'B', 'D', 'E', 'H', 'O'] }).expect(422);
    expect(busy.body.code).toBe('ERP-ORG-036');
    await http().post('/api/v1/org/departments/P/active').set(as(U.fc)).send({ active: false }).expect(201);
    const inactive = await http().post('/api/v1/org/cost-centres').set(as(U.fc)).send({ profitCentre: '01UVTA', department: 'P', num: '02', name: 'Second desk' }).expect(422);
    expect(inactive.body.code).toBe('ERP-ORG-035');
    const used = await delRefused('/api/v1/org/departments/P');
    expect(used.body.code).toMatch(/ERP-ORG-03[06]/);
    await del('/api/v1/org/cost-centres/01UVTAP01');
    // still used by its catalogue entries P01 and P02, so it stays (deactivated)
    const stillUsed = await delRefused('/api/v1/org/departments/P');
    expect(stillUsed.body.code).toMatch(/ERP-ORG-03[06]/);
    const defaults = await http().get('/api/v1/org/default-departments/PKG?le=UVWL').set(as(U.maker)).expect(200);
    expect(defaults.body).not.toContain('K');
  });

  it('deactivates top down after confirmation, and deletes only once children are rolled back', async () => {
    // a product group used by an active profit centre stays active
    const used = await http().post('/api/v1/org/segments-product/F/active').set(as(U.fc)).send({ active: false }).expect(422);
    expect(used.body.code).toBe('ERP-ORG-047');
    // deactivating the profit centre takes its cost centres with it, but only once confirmed
    const ask = await http().post('/api/v1/org/profit-centres/04XZCF/active').set(as(U.fc)).send({ active: false }).expect(422);
    expect(ask.body).toMatchObject({ code: 'ERP-ORG-052', children: [{ kind: 'cost centres', n: 1, codes: '04XZCFH01' }] });
    const imp = await http().get('/api/v1/org/impact/profit_centre/04XZCF?action=deactivate').set(as(U.maker)).expect(200);
    expect(imp.body).toEqual([{ kind: 'cost centres', n: 1, codes: '04XZCFH01', effect: 'with' }]);
    const done = await http().post('/api/v1/org/profit-centres/04XZCF/active').set(as(U.fc)).send({ active: false, withChildren: true }).expect(201);
    expect(done.body.alsoDeactivated).toEqual([{ kind: 'cost centres', n: 1, codes: '04XZCFH01' }]);
    await http().post('/api/v1/org/segments-product/F/active').set(as(U.fc)).send({ active: false }).expect(201);
    let d = await http().get('/api/v1/org/details').set(as(U.maker)).expect(200);
    expect(d.body.segments.find((s: any) => s.code === 'F' && s.kind === 'product').active).toBe(false);
    expect(d.body.costCentres.find((c: any) => c.code === '04XZCFH01').active).toBe(false);
    const cc = await http().post('/api/v1/org/cost-centres').set(as(U.fc)).send({ profitCentre: '04XZCF', entries: ['H02'] }).expect(422);
    expect(cc.body.code).toBe('ERP-ORG-023');
    // reactivating never reactivates children
    await http().post('/api/v1/org/segments-product/F/active').set(as(U.fc)).send({ active: true }).expect(201);
    await http().post('/api/v1/org/profit-centres/04XZCF/active').set(as(U.fc)).send({ active: true }).expect(201);
    let g = await http().get('/api/v1/org/gaps').set(as(U.maker)).expect(200);
    expect(g.body.coverage.find((c: any) => c.profit_centre === '04XZCF')).toMatchObject({ status: 'only_inactive', cc_active: 0 });
    // delete refused while children exist, and says which
    const inUse = await delRefused('/api/v1/org/profit-centres/04XZCF');
    expect(inUse.body).toMatchObject({ code: 'ERP-ORG-030', blockers: [{ kind: 'cost centres', codes: '04XZCFH01' }] });
    expect(inUse.body.message).toMatch(/Roll those back first/);
    await del('/api/v1/org/cost-centres/04XZCFH01');
    g = await http().get('/api/v1/org/gaps').set(as(U.maker)).expect(200);
    expect(g.body.gaps).toContainEqual(expect.objectContaining({ severity: 'error', object: 'profit_centre', code: '04XZCF' }));
    await del('/api/v1/org/profit-centres/04XZCF');
    await del('/api/v1/org/plants/04XZ');
    await del('/api/v1/org/business-places/XYZ-MH');
    const seg = await delRefused('/api/v1/org/segments/unit/P');
    expect(seg.body.code).toBe('ERP-ORG-030');
    await del('/api/v1/org/segments/product/F');
    await http().post('/api/v1/org/legal-entities/XYZL/active').set(as(U.maker)).send({ active: false }).expect(403);
    await http().post('/api/v1/org/nothing/X/active').set(as(U.fc)).send({ active: false }).expect(404);
  });
});
