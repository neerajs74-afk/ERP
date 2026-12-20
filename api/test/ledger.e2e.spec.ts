import { execSync } from 'child_process';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import path from 'path';

// Test database: built fresh from the migration + synthetic seed.
const PGHOST = process.env.PGHOST ?? '/tmp/pgt';
const PGPORT = process.env.PGPORT ?? '5433';
const DB = 'erp_api_test';
const root = path.resolve(__dirname, '../..');
const psql = (args: string) =>
  execSync(`psql -h ${PGHOST} -p ${PGPORT} -U postgres -v ON_ERROR_STOP=1 -q ${args}`, { stdio: 'pipe' });

const T = 'a0000000-0000-0000-0000-000000000001';
const U = {
  maker: '30000000-0000-0000-0000-000000000001',
  checker: '30000000-0000-0000-0000-000000000002',
  senior: '30000000-0000-0000-0000-000000000003',
  fc: '30000000-0000-0000-0000-000000000004',
  admin: '30000000-0000-0000-0000-000000000005',
};

let app: INestApplication;
const as = (user: string, tenant = T) => ({ 'x-tenant-id': tenant, 'x-user-id': user });
const line = (accountCode: string, dc: 'D' | 'C', amount: number, extra: Record<string, unknown> = {}) => ({
  accountCode, dc, amount, businessPlaceCode: 'XYZ-UP', profitCentreCode: '03XZAC', ...extra,
});

beforeAll(async () => {
  psql(`-c "DROP DATABASE IF EXISTS ${DB}" -c "CREATE DATABASE ${DB}"`);
  psql(`-d ${DB} -f ${root}/db/migrations/0001_ledger_core.sql`);
  psql(`-d ${DB} -f ${root}/db/migrations/0002_auth.sql`);
  psql(`-d ${DB} -f ${root}/db/migrations/0003_permissions_numbering_evidence.sql`);
  psql(`-d ${DB} -f ${root}/db/migrations/0004_gst_series_ob_acceptance.sql`);
  psql(`-d ${DB} -f ${root}/db/migrations/0005_org_coding_segments_cc_templates.sql`);
  psql(`-d ${DB} -f ${root}/db/migrations/0006_structured_periods_material_group.sql`);
  psql(`-d ${DB} -f ${root}/db/migrations/0007_material_master.sql`);
  psql(`-d ${DB} -f ${root}/db/migrations/0008_org_master_details.sql`);
  psql(`-d ${DB} -f ${root}/db/migrations/0009_pin_state_check.sql`);
  psql(`-d ${DB} -f ${root}/db/migrations/0010_cost_centre_definitions.sql`);
  psql(`-d ${DB} -f ${root}/db/migrations/0011_group_departments.sql`);
  psql(`-d ${DB} -f ${root}/db/seed/0001_synthetic_abg.sql`);
  process.env.DATABASE_URL = `postgres://erp_app@/${DB}?host=${PGHOST}&port=${PGPORT}`;
  process.env.AUTH_MODE = 'dev';
  const { createApp } = await import('../src/app');
  app = await createApp();
  await app.init();
}, 60000);

afterAll(async () => { await app?.close(); });

describe('Ledger Core API', () => {
  const http = () => request(app.getHttpServer());

  it('health check', async () => {
    await http().get('/health').expect(200, { status: 'ok' });
  });

  it('rejects calls without a known user', async () => {
    await http().get('/api/v1/legal-entities').expect(401);
    await http().get('/api/v1/legal-entities').set(as('39999999-0000-0000-0000-000000000000')).expect(401);
  });

  it('lists the synthetic group masters', async () => {
    const les = await http().get('/api/v1/legal-entities').set(as(U.maker)).expect(200);
    expect(les.body.map((l: any) => l.code)).toEqual(['UVWL', 'XYZL']);
    const accts = await http().get('/api/v1/accounts?le=XYZL').set(as(U.maker)).expect(200);
    expect(accts.body.find((a: any) => a.code === '200100').recon).toBe('vendor');
  });

  it('loads opening balances in the migration period and locks', async () => {
    const ob = await http().post('/api/v1/journals').set(as(U.fc)).send({
      leCode: 'XYZL', docType: 'OB', docDate: '2026-11-30', postingDate: '2026-11-30',
      lines: [line('100100', 'D', 400000), line('300100', 'C', 400000)],
    }).expect(201);
    expect(ob.body.status).toBe('draft');
    expect(ob.body.doc_number).toBeNull();
    const staged = await http().post(`/api/v1/journals/${ob.body.doc_id}/submit`).set(as(U.fc)).expect(201);
    expect(staged.body.status).toBe('submitted');
    const one = await http().post(`/api/v1/journals/${ob.body.doc_id}/approve`).set(as(U.checker)).expect(422);
    expect(one.body.code).toBe('ERP-OB-010');
    await http().post('/api/v1/migration/XYZL/accept').set(as(U.fc)).send({ acknowledge: true, note: 'Test load without a legacy trial balance' }).expect(201);
    const posted = await http().get(`/api/v1/journals/${ob.body.doc_id}`).set(as(U.fc)).expect(200);
    expect(posted.body.doc_number).toBe('OB/XYZL/2026-27/000001');
    expect(posted.body.period).toBe(0);
  });

  let jv1: string;
  it('runs maker-checker on a manual journal', async () => {
    const d = await http().post('/api/v1/journals').set(as(U.maker)).send({
      leCode: 'XYZL', docDate: '2026-12-05', postingDate: '2026-12-05', reference: 'RENT-DEC',
      lines: [line('500100', 'D', 45000, { costCentreCode: '03XZACA01' }), line('100100', 'C', 45000)],
    }).expect(201);
    jv1 = d.body.doc_id;
    await http().post(`/api/v1/journals/${jv1}/submit`).set(as(U.maker)).expect(201);
    const self = await http().post(`/api/v1/journals/${jv1}/approve`).set(as(U.maker)).expect(422);
    expect(self.body.code).toBe('ERP-WF-004');
    const ok = await http().post(`/api/v1/journals/${jv1}/approve`).set(as(U.checker)).send({ note: 'ok' }).expect(201);
    expect(ok.body.status).toBe('posted');
    expect(ok.body.doc_number).toBe('JV/XYZL/2026-27/000001');
    expect(ok.body.lines[0].segment_code).toBe('A');
    expect(ok.body.lines[0].amount_group).toBe('45000.00');   // group currency is INR
    expect(ok.body.doc_prefix).toBe('JV/XYZL/2026-27/');
    expect(ok.body.doc_seq).toBe('1');
  });

  it('returns rule codes for broken journals', async () => {
    const noCc = await http().post('/api/v1/journals').set(as(U.maker)).send({
      leCode: 'XYZL', docDate: '2026-12-06', postingDate: '2026-12-06',
      lines: [line('500100', 'D', 10), line('100100', 'C', 10)],
    }).expect(422);
    expect(noCc.body.code).toBe('ERP-FI-003');

    const unbalanced = await http().post('/api/v1/journals').set(as(U.maker)).send({
      leCode: 'XYZL', docDate: '2026-12-06', postingDate: '2026-12-06',
      lines: [line('500300', 'D', 100, { costCentreCode: '03XZACA01' }), line('100100', 'C', 90)],
    }).expect(201);
    const r = await http().post(`/api/v1/journals/${unbalanced.body.doc_id}/submit`).set(as(U.maker)).expect(422);
    expect(r.body.code).toBe('ERP-FI-001');

    const badCode = await http().post('/api/v1/journals').set(as(U.maker)).send({
      leCode: 'XYZL', docDate: '2026-12-06', postingDate: '2026-12-06',
      lines: [line('777777', 'D', 10), line('100100', 'C', 10)],
    }).expect(422);
    expect(badCode.body.code).toBe('ERP-REQ-002');

    await http().post('/api/v1/journals').set(as(U.maker)).send({ leCode: 'XYZL', lines: [] }).expect(400);
  });

  it('sends large journals to a Finance Manager and keeps numbers gap-free', async () => {
    const d = await http().post('/api/v1/journals').set(as(U.maker)).send({
      leCode: 'XYZL', docDate: '2026-12-08', postingDate: '2026-12-08',
      lines: [
        line('500200', 'D', 600000, { costCentreCode: '03XZACA01' }),
        line('200100', 'C', 600000, { bpCode: 'V0001', bpRole: 'vendor', dueDate: '2027-01-22' }),
      ],
    }).expect(201);
    await http().post(`/api/v1/journals/${d.body.doc_id}/submit`).set(as(U.maker)).expect(201);
    const low = await http().post(`/api/v1/journals/${d.body.doc_id}/approve`).set(as(U.checker)).expect(422);
    expect(low.body.code).toBe('ERP-WF-005');
    const ok = await http().post(`/api/v1/journals/${d.body.doc_id}/approve`).set(as(U.senior)).expect(201);
    expect(ok.body.doc_number).toBe('JV/XYZL/2026-27/000002');
    const ledger = await http().get('/api/v1/reports/bp-ledger?le=XYZL&bp=V0001').set(as(U.maker)).expect(200);
    expect(ledger.body.at(-1).running_inr).toBe('-600000.00');
  });

  it('reverses a posted journal once', async () => {
    const rv = await http().post(`/api/v1/journals/${jv1}/reverse`).set(as(U.checker)).send({ postingDate: '2026-12-10' }).expect(201);
    expect(rv.body.doc_number).toBe('RV/XYZL/2026-27/000001');
    expect(rv.body.lines[0].dc).toBe('C');
    const again = await http().post(`/api/v1/journals/${jv1}/reverse`).set(as(U.checker)).send({}).expect(422);
    expect(again.body.code).toBe('ERP-FI-031');
  });

  it('produces a trial balance that nets to zero in INR (local and group)', async () => {
    const tb = await http().get('/api/v1/reports/trial-balance?le=XYZL&fy=2026').set(as(U.fc)).expect(200);
    expect(tb.body.totals.balance_inr).toBe('0.00');
    expect(tb.body.totals.balance_group).toBe('0.00');
    const rent = tb.body.rows.find((r: any) => r.account_code === '500100');
    expect(rent.balance_inr).toBe('0.00');
  });

  it('controls periods by role', async () => {
    await http().post('/api/v1/periods/XYZL/2026/9').set(as(U.fc)).send({ roleGroup: 'finance', open: false }).expect(201);
    const fc = await http().post('/api/v1/periods/XYZL/2026/9').set(as(U.fc)).send({ roleGroup: 'finance', open: true, reason: 'x' }).expect(422);
    expect(fc.body.code).toBe('ERP-PER-001');
    await http().post('/api/v1/periods/XYZL/2026/9').set(as(U.admin)).send({ roleGroup: 'finance', open: true, reason: 'late bank charges' }).expect(201);
    const p = await http().get('/api/v1/periods/XYZL/2026').set(as(U.fc)).expect(200);
    expect(p.body.find((r: any) => r.period === 9).open.finance).toBe(true);
  });

  it('keeps the audit chain intact', async () => {
    const a = await http().get('/api/v1/audit/verify').set(as(U.fc)).expect(200);
    expect(a.body.intact).toBe(true);
    expect(a.body.events).toBeGreaterThan(50);
  });

  it('isolates tenants', async () => {
    psql(`-d ${DB} -c "SET search_path=erp; SELECT set_config('app.tenant_id','a0000000-0000-0000-0000-000000000002',false);
      INSERT INTO tenant VALUES ('a0000000-0000-0000-0000-000000000002','SOLO','Solo (synthetic)','INR');
      INSERT INTO app_user (user_id, tenant_id, email, display_name) VALUES ('40000000-0000-0000-0000-000000000001','a0000000-0000-0000-0000-000000000002','solo@x.test','Solo');"`);
    const other = as('40000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000002');
    const les = await http().get('/api/v1/legal-entities').set(other).expect(200);
    expect(les.body).toEqual([]);
    await http().get(`/api/v1/journals/${jv1}`).set(other).expect(404);
    // a user of tenant A cannot claim tenant B
    await http().get('/api/v1/legal-entities').set(as(U.maker, 'a0000000-0000-0000-0000-000000000002')).expect(401);
  });
});

describe('Session and lookups', () => {
  const http = () => request(app.getHttpServer());
  it('returns me with roles per LE', async () => {
    const me = await http().get('/api/v1/me').set(as(U.senior)).expect(200);
    expect(me.body.tenant_code).toBe('ABG');
    const xyz = me.body.roles.find((r: any) => r.le_code === 'XYZL');
    expect(xyz.roles).toEqual(['finance_manager']);
    expect(xyz.permissions).toContain('journal.approve_above_limit');
    expect(xyz.approval_mode).toBe('tiered');
  });
  it('returns lookups without the OB clearing account', async () => {
    const l = await http().get('/api/v1/lookups?le=XYZL').set(as(U.maker)).expect(200);
    expect(l.body.accounts.some((a: any) => a.code === '999999')).toBe(false);
    expect(l.body.businessPlaces.map((b: any) => b.code)).toEqual(['XYZ-KA', 'XYZ-UP']);
    expect(l.body.partners.filter((p: any) => p.code === 'B0001').length).toBe(2);
  });
  it('lists journals and the approval inbox', async () => {
    const all = await http().get('/api/v1/journals?le=XYZL&status=posted').set(as(U.fc)).expect(200);
    expect(all.body.length).toBeGreaterThanOrEqual(4);
    const inboxMaker = await http().get('/api/v1/journals?inbox=1').set(as(U.maker)).expect(200);
    expect(inboxMaker.body.every((j: any) => !j.mine)).toBe(true);
  });
  it('dev user list is tenant-scoped', async () => {
    const u = await http().get(`/api/v1/dev/users?tenant=${T}`).expect(200);
    expect(u.body.length).toBe(5);
  });
});
