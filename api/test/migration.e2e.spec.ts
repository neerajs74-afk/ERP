import { execSync } from 'child_process';
import path from 'path';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { parseAmount, parseCsv } from '../src/csv';

describe('CSV helpers', () => {
  it('reads quoted fields and amounts in Indian or Western format', () => {
    expect(parseCsv('a,b\r\n"x, y","say ""hi"""\n')).toEqual([['a', 'b'], ['x, y', 'say "hi"']]);
    expect(parseAmount('1,00,000.5')).toBe('100000.50');
    expect(parseAmount('(2,500)')).toBe('-2500.00');
    expect(parseAmount('-0')).toBe('0.00');
    expect(parseAmount('12.345')).toBeNull();
    expect(parseAmount('Rs 10')).toBeNull();
  });
});

const PGHOST = process.env.PGHOST ?? '/tmp/pgt';
const PGPORT = process.env.PGPORT ?? '5433';
const DB = 'erp_mig_test';
const root = path.resolve(__dirname, '../..');
const psql = (args: string) =>
  execSync(`psql -h ${PGHOST} -p ${PGPORT} -U postgres -v ON_ERROR_STOP=1 -q -tA ${args}`, { stdio: 'pipe' }).toString().trim();
const T = 'a0000000-0000-0000-0000-000000000001';
const FC = '30000000-0000-0000-0000-000000000004';
const MAKER = '30000000-0000-0000-0000-000000000001';
const as = (u: string) => ({ 'x-tenant-id': T, 'x-user-id': u });

let app: INestApplication;
beforeAll(async () => {
  psql(`-c "DROP DATABASE IF EXISTS ${DB} WITH (FORCE)" -c "CREATE DATABASE ${DB}"`);
  for (const f of ['migrations/0001_ledger_core.sql', 'migrations/0002_auth.sql', 'migrations/0003_permissions_numbering_evidence.sql',
                   'migrations/0004_gst_series_ob_acceptance.sql', 'migrations/0005_org_coding_segments_cc_templates.sql', 'migrations/0006_structured_periods_material_group.sql', 'migrations/0007_material_master.sql', 'migrations/0008_org_master_details.sql', 'migrations/0009_pin_state_check.sql', 'migrations/0010_cost_centre_definitions.sql', 'migrations/0011_group_departments.sql', 'seed/0001_synthetic_abg.sql']) psql(`-d ${DB} -f ${root}/db/${f}`);
  Object.assign(process.env, { DATABASE_URL: `postgres://erp_app@/${DB}?host=${PGHOST}&port=${PGPORT}`, AUTH_MODE: 'dev', MAIL_PROVIDER: 'none' });
  const { createApp } = await import('../src/app');
  app = await createApp();
  await app.init();
}, 60000);
afterAll(async () => { await app?.close(); });

describe('Opening balance upload, guided acceptance, delete for reload', () => {
  const http = () => request(app.getHttpServer());
  const up = (kind: string, csv: string, fileName = `${kind}.csv`) =>
    http().post('/api/v1/migration/XYZL/upload').set(as(FC)).send({ kind, fileName, csv });

  it('serves templates', async () => {
    const t = await http().get('/api/v1/migration/templates/open_items').set(as(FC)).expect(200);
    expect(t.text.split('\r\n')[0]).toBe('role,bp_code,reference,document_date,due_date,amount,business_place,profit_centre,text');
    const list = await http().get('/api/v1/migration/templates').set(as(FC)).expect(200);
    expect(list.body.map((x: any) => x.kind)).toEqual(['gl', 'open_items', 'legacy_tb']);
  });

  it('rejects a file with errors row by row and loads nothing', async () => {
    const csv = 'account_code,business_place,profit_centre,cost_centre,balance,text\n' +
      '100100,XYZ-UP,03XZAC,,250000,Bank\n200100,XYZ-UP,03XZAC,,-5000,Vendors\n500100,XYZ-UP,03XZAC,,1200,Rent YTD\n777777,XYZ-UP,03XZAC,,10,?\n300100,XYZ-UP,03XZAC,,abc,Capital\n';
    const r = await up('gl', csv).expect(422);
    expect(r.body.code).toBe('ERP-OB-020');
    expect(r.body.rows.map((x: any) => x.row)).toEqual([3, 4, 5, 6]);
    expect(r.body.rows[0].message).toMatch(/control account; load it with the open items template/);
    expect(r.body.rows[1].message).toMatch(/needs a cost centre/);
    const st = await http().get('/api/v1/migration/XYZL/status').set(as(FC)).expect(200);
    expect(st.body.staged).toBe(0);
  });

  it('stages GL balances and open items with automatic clearing lines and the source file as evidence', async () => {
    const gl = await up('gl', 'account_code,business_place,profit_centre,cost_centre,balance,text\n' +
      '100100,XYZ-UP,03XZAC,,"2,50,000.00",HDFC\n120100,XYZ-KA,01XZPE,,40000,Raw material\n300100,XYZ-UP,03XZAC,,"(2,45,500)",Share capital\n500100,XYZ-UP,03XZAC,03XZACA01,1500,Rent YTD\n').expect(201);
    expect(gl.body.lines).toBe(6);          // 4 rows + clearing for XYZ-UP/03XZAC and XYZ-KA/01XZPE
    const oi = await up('open_items', 'role,bp_code,reference,document_date,due_date,amount,business_place,profit_centre,text\n' +
      'vendor,V0001,SKT/1123,2026-11-12,2026-12-27,18500,XYZ-UP,03XZAC,Freight\n' +
      'customer,C0001,XYZ/INV/0981,2026-11-20,2026-12-20,64000,XYZ-UP,03XZAC,\n' +
      'vendor,V0002,ADV-7,2026-11-25,2026-11-25,-10000,XYZ-UP,03XZAC,Advance paid\n').expect(201);
    const doc = await http().get(`/api/v1/journals/${oi.body.docId}`).set(as(FC)).expect(200);
    expect(doc.body.status).toBe('submitted');
    expect(doc.body.evidence_count).toBe(1);
    const v1 = doc.body.lines.find((l: any) => l.bp_code === 'V0001');
    expect([v1.dc, v1.account_code, v1.due_date]).toEqual(['C', '200100', '2026-12-27']);
    expect(doc.body.lines.find((l: any) => l.bp_code === 'V0002').dc).toBe('D');   // advance
    const st = await http().get('/api/v1/migration/XYZL/status').set(as(FC)).expect(200);
    expect(st.body.staged).toBe(2);
    // GL rows net 46,000 Dr, open items 55,500 Dr: the clearing account holds 1,01,500 Cr. Flagged, not blocked.
    expect(st.body.clearing_inr).toBe('-101500.00');
  });

  it('guides acceptance and allows delete for reload', async () => {
    const st = await http().get('/api/v1/migration/XYZL/status').set(as(FC)).expect(200);
    expect(st.body.checks.find((c: any) => c.key === 'clearing').ok).toBe(false);
    expect(st.body.needsAcknowledgement).toBe(true);
    const noAck = await http().post('/api/v1/migration/XYZL/accept').set(as(FC)).send({ acknowledge: true, note: 'short' }).expect(422);
    expect(noAck.body.code).toBe('ERP-OB-008');
    await http().post('/api/v1/migration/XYZL/reset').set(as(MAKER)).send({ reason: 'not mine to do' }).expect(422);
    const del = await http().post('/api/v1/migration/XYZL/reset').set(as(FC)).send({ reason: 'Clearing does not net; re-export from the old system' }).expect(201);
    expect(del.body.deleted).toBe(2);
    expect((await http().get('/api/v1/migration/XYZL/status').set(as(FC))).body.staged).toBe(0);
  });

  it('accepts a clean reload without acknowledgement', async () => {
    await up('gl', 'account_code,business_place,profit_centre,cost_centre,balance\n100100,XYZ-UP,03XZAC,,250000\n300100,XYZ-UP,03XZAC,,-250000\n').expect(201);
    await up('legacy_tb', 'account_code,balance\n100100,250000\n300100,-250000\n').expect(201);
    const st = await http().get('/api/v1/migration/XYZL/status').set(as(FC)).expect(200);
    expect(st.body.needsAcknowledgement).toBe(false);
    const ok = await http().post('/api/v1/migration/XYZL/accept').set(as(FC)).send({}).expect(201);
    expect(ok.body.documents).toBe(1);
    const again = await up('gl', 'account_code,business_place,profit_centre,cost_centre,balance\n100100,XYZ-UP,03XZAC,,1\n300100,XYZ-UP,03XZAC,,-1\n').expect(422);
    expect(again.body.code).toBe('ERP-OB-001');
  });
});

describe('GST series setup', () => {
  const http = () => request(app.getHttpServer());
  const series = (prefix: string, seqWidth: number, docKind = 'INV', businessPlaceCode = 'XYZ-UP') =>
    ({ businessPlaceCode, fiscalYear: 2026, docKind, prefix, seqWidth });

  it('checks a proposal without saving it', async () => {
    const c = await http().post('/api/v1/admin/gst-series/check').set(as(FC)).send(series('INV/2627/', 5)).expect(201);
    expect(c.body).toMatchObject({ ok: true, first_number: 'INV/2627/00001', last_number: 'INV/2627/99999', length: 14 });
    expect((await http().get('/api/v1/admin/gst-series').set(as(FC))).body.series).toHaveLength(0);
    const long = await http().post('/api/v1/admin/gst-series/check').set(as(FC)).send(series('INVOICE/2026-27/', 3)).expect(422);
    expect(long.body.code).toBe('ERP-NUM-002');
  });

  it('creates series per GSTIN and refuses collisions', async () => {
    await http().post('/api/v1/admin/gst-series').set(as(FC)).send(series('INV/2627/', 5)).expect(201);
    await http().post('/api/v1/admin/gst-series').set(as(FC)).send(series('CN/2627/', 5, 'CRN')).expect(201);
    const clash = await http().post('/api/v1/admin/gst-series/check').set(as(FC)).send(series('INV/2627/9', 4, 'DBN')).expect(422);
    expect(clash.body.code).toBe('ERP-NUM-005');
    await http().post('/api/v1/admin/gst-series').set(as(FC)).send(series('', 8, 'INV', 'XYZ-KA')).expect(201);
    const list = await http().get('/api/v1/admin/gst-series?fy=2026').set(as(FC)).expect(200);
    expect(list.body.series.map((s: any) => `${s.business_place_code}:${s.first_number}`)).toEqual(['XYZ-KA:00000001', 'XYZ-UP:CN/2627/00001', 'XYZ-UP:INV/2627/00001']);
    await http().post('/api/v1/admin/gst-series').set(as(MAKER)).send(series('DN/2627/', 5, 'DBN')).expect(403);
  });
});
