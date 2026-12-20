import { execSync } from 'child_process';
import { createHash } from 'crypto';
import path from 'path';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';

const PGHOST = process.env.PGHOST ?? '/tmp/pgt';
const PGPORT = process.env.PGPORT ?? '5433';
const DB = 'erp_perm_test';
const root = path.resolve(__dirname, '../..');
const psql = (args: string) =>
  execSync(`psql -h ${PGHOST} -p ${PGPORT} -U postgres -v ON_ERROR_STOP=1 -q -tA ${args}`, { stdio: 'pipe' }).toString().trim();
const T = 'a0000000-0000-0000-0000-000000000001';
const U = {
  maker: '30000000-0000-0000-0000-000000000001', checker: '30000000-0000-0000-0000-000000000002',
  fm: '30000000-0000-0000-0000-000000000003', fc: '30000000-0000-0000-0000-000000000004', admin: '30000000-0000-0000-0000-000000000005',
};
const as = (u: string) => ({ 'x-tenant-id': T, 'x-user-id': u });
const line = (accountCode: string, dc: 'D' | 'C', amount: number, extra: Record<string, unknown> = {}) =>
  ({ accountCode, dc, amount, businessPlaceCode: 'XYZ-UP', profitCentreCode: '03XZAC', ...extra });

let app: INestApplication;
beforeAll(async () => {
  psql(`-c "DROP DATABASE IF EXISTS ${DB} WITH (FORCE)" -c "CREATE DATABASE ${DB}"`);
  for (const f of ['migrations/0001_ledger_core.sql', 'migrations/0002_auth.sql', 'migrations/0003_permissions_numbering_evidence.sql', 'migrations/0004_gst_series_ob_acceptance.sql', 'migrations/0005_org_coding_segments_cc_templates.sql', 'migrations/0006_structured_periods_material_group.sql', 'migrations/0007_material_master.sql', 'migrations/0008_org_master_details.sql', 'migrations/0009_pin_state_check.sql', 'migrations/0010_cost_centre_definitions.sql', 'migrations/0011_group_departments.sql', 'seed/0001_synthetic_abg.sql']) {
    psql(`-d ${DB} -f ${root}/db/${f}`);
  }
  Object.assign(process.env, { DATABASE_URL: `postgres://erp_app@/${DB}?host=${PGHOST}&port=${PGPORT}`, AUTH_MODE: 'dev', MAIL_PROVIDER: 'none' });
  const { createApp } = await import('../src/app');
  app = await createApp();
  await app.init();
}, 60000);
afterAll(async () => { await app?.close(); });

describe('Roles, approval modes and segregation of duties', () => {
  const http = () => request(app.getHttpServer());

  it('lists roles, permissions and SoD rules for user managers only', async () => {
    const r = await http().get('/api/v1/admin/roles').set(as(U.admin)).expect(200);
    expect(r.body.roles.map((x: any) => x.code)).toContain('accountant_direct');
    expect(r.body.permissions.find((p: any) => p.code === 'journal.post_direct').sensitive).toBe(false);
    expect(r.body.sodRules.some((s: any) => s.level === 'block')).toBe(true);
    await http().get('/api/v1/admin/roles').set(as(U.maker)).expect(403);
  });

  it('refuses conflicting authorities and changes nothing', async () => {
    const r = await http().put(`/api/v1/admin/users/${U.checker}/roles`).set(as(U.admin)).send({ le: 'XYZL', roles: ['approver', 'super_admin'] }).expect(422);
    expect(r.body.code).toBe('ERP-SOD-001');
    const me = await http().get('/api/v1/me').set(as(U.checker)).expect(200);
    expect(me.body.roles.find((x: any) => x.le_code === 'XYZL').roles).toEqual(['approver']);
    const self = await http().put(`/api/v1/admin/users/${U.admin}/roles`).set(as(U.admin)).send({ le: 'XYZL', roles: ['viewer'] }).expect(403);
    expect(self.body.code).toBe('ERP-SOD-002');
  });

  it('returns warnings for flagged combinations', async () => {
    const r = await http().put(`/api/v1/admin/users/${U.maker}/roles`).set(as(U.admin)).send({ le: 'XYZL', roles: ['accountant_direct', 'approver'] }).expect(200);
    expect(r.body.warnings.map((w: any) => w.perm_a + '+' + w.perm_b)).toEqual(['journal.post_direct+journal.approve']);
    await http().put(`/api/v1/admin/users/${U.maker}/roles`).set(as(U.admin)).send({ le: 'XYZL', roles: ['accountant_direct'] }).expect(200);
  });

  it('lets a small organisation post directly when the LE is in direct mode', async () => {
    await http().put('/api/v1/admin/legal-entities/XYZL/approval').set(as(U.maker)).send({ mode: 'direct' }).expect(403);
    const m = await http().put('/api/v1/admin/legal-entities/XYZL/approval').set(as(U.fc)).send({ mode: 'direct' }).expect(200);
    expect(m.body.approval_mode).toBe('direct');
    const d = await http().post('/api/v1/journals').set(as(U.maker)).send({
      leCode: 'XYZL', docDate: '2026-12-03', postingDate: '2026-12-03',
      lines: [line('500300', 'D', 250, { costCentreCode: '03XZACA01' }), line('100100', 'C', 250)] }).expect(201);
    const p = await http().post(`/api/v1/journals/${d.body.doc_id}/submit`).set(as(U.maker)).expect(201);
    expect(p.body.status).toBe('posted');
    expect(p.body.approved_by).toBeNull();
    expect(p.body.doc_number).toBe('JV/XYZL/2026-27/000001');
    await http().put('/api/v1/admin/legal-entities/XYZL/approval').set(as(U.fc)).send({ mode: 'tiered', thresholdInr: 500000 }).expect(200);
    await http().put(`/api/v1/admin/users/${U.maker}/roles`).set(as(U.admin)).send({ le: 'XYZL', roles: ['accountant'] }).expect(200);
  });

  it('edits and discards own drafts only', async () => {
    const d = await http().post('/api/v1/journals').set(as(U.maker)).send({
      leCode: 'XYZL', docDate: '2026-12-04', postingDate: '2026-12-04',
      lines: [line('500300', 'D', 10, { costCentreCode: '03XZACA01' }), line('100100', 'C', 10)] }).expect(201);
    const body = { leCode: 'XYZL', docDate: '2026-12-04', postingDate: '2026-12-04', headerText: 'Bank charges, corrected',
      lines: [line('500300', 'D', 12.5, { costCentreCode: '03XZACA01' }), line('100100', 'C', 12.5)] };
    const other = await http().put(`/api/v1/journals/${d.body.doc_id}`).set(as(U.checker)).send(body).expect(422);
    expect(other.body.code).toBe('ERP-WF-012');
    const e = await http().put(`/api/v1/journals/${d.body.doc_id}`).set(as(U.maker)).send(body).expect(200);
    expect(e.body.lines[0].amount_doc).toBe('12.50');
    const x = await http().post(`/api/v1/journals/${d.body.doc_id}/discard`).set(as(U.maker)).expect(201);
    expect(x.body.status).toBe('discarded');
  });
});

describe('Opening balances: exact match, lock, evidenced correction', () => {
  const http = () => request(app.getHttpServer());
  let obId = '';

  it('stages uploaded opening balances and accepts them on the user\'s guided decision', async () => {
    const ob = await http().post('/api/v1/journals').set(as(U.fc)).send({
      leCode: 'XYZL', docType: 'OB', docDate: '2026-11-30', postingDate: '2026-11-30',
      lines: [line('100100', 'D', 300000), line('300100', 'C', 300000)] }).expect(201);
    obId = ob.body.doc_id;
    await http().post(`/api/v1/journals/${obId}/submit`).set(as(U.fc)).expect(201);

    const notNet = await http().post('/api/v1/migration/XYZL/legacy-tb').set(as(U.fc)).send({ rows: [{ accountCode: '100100', balance: 300000 }] }).expect(422);
    expect(notNet.body.code).toBe('ERP-OB-020');
    expect(notNet.body.rows[0].message).toMatch(/does not net to zero/);
    await http().post('/api/v1/migration/XYZL/legacy-tb').set(as(U.fc))
      .send({ rows: [{ accountCode: '100100', balance: '300050.00' }, { accountCode: '300100', balance: '-300050.00' }] }).expect(201);
    const st = await http().get('/api/v1/migration/XYZL/status').set(as(U.fc)).expect(200);
    expect(st.body.differing).toBe(2);
    expect(st.body.canAccept).toBe(true);
    expect(st.body.needsAcknowledgement).toBe(true);
    const noAck = await http().post('/api/v1/migration/XYZL/accept').set(as(U.fc)).send({}).expect(422);
    expect(noAck.body.code).toBe('ERP-OB-008');
    const ok = await http().post('/api/v1/migration/XYZL/accept').set(as(U.fc))
      .send({ acknowledge: true, note: 'Old system had an unreconciled 50 in bank; to be corrected with the statement' }).expect(201);
    expect(ok.body.documents).toBe(1);
    const after = await http().get('/api/v1/migration/XYZL/status').set(as(U.fc)).expect(200);
    expect(after.body.locked).toBe(true);
    expect(after.body.accepted.by).toBe('Farhan Controller');
  });

  it('corrects a locked opening balance only with a reason, evidence and a second person', async () => {
    const oc = await http().post('/api/v1/journals').set(as(U.fc)).send({
      leCode: 'XYZL', docType: 'OC', correctsDocId: obId, docDate: '2026-12-02', postingDate: '2026-12-02',
      headerText: 'HDFC statement of 30 Nov shows 50 more than the legacy ledger',
      lines: [line('100100', 'D', 50), line('300100', 'C', 50)] }).expect(201);
    const noEv = await http().post(`/api/v1/journals/${oc.body.doc_id}/submit`).set(as(U.fc)).expect(422);
    expect(noEv.body.code).toBe('ERP-OC-004');

    const pdf = Buffer.from('%PDF-1.4 HDFC statement page 3');
    const ev = await http().post(`/api/v1/journals/${oc.body.doc_id}/evidence`).set(as(U.fc))
      .send({ fileName: 'hdfc-nov26.pdf', contentType: 'application/pdf', contentBase64: pdf.toString('base64'), note: 'Closing balance' }).expect(201);
    expect(ev.body.sha256).toBe(createHash('sha256').update(pdf).digest('hex'));

    const sub = await http().post(`/api/v1/journals/${oc.body.doc_id}/submit`).set(as(U.fc)).expect(201);
    expect(sub.body.status).toBe('submitted');
    expect(sub.body.evidence_count).toBe(1);
    const ok = await http().post(`/api/v1/journals/${oc.body.doc_id}/approve`).set(as(U.checker)).expect(201);
    expect(ok.body.doc_number).toBe('OC/XYZL/2026-27/000001');
    expect(ok.body.corrects_doc_number).toBe('OB/XYZL/2026-27/000001');

    const list = await http().get(`/api/v1/journals/${oc.body.doc_id}/evidence`).set(as(U.checker)).expect(200);
    expect(list.body[0].uploaded_by_name).toBe('Farhan Controller');
    const dl = await http().get(`/api/v1/journals/${oc.body.doc_id}/evidence/${ev.body.evidence_id}`).set(as(U.checker))
      .buffer(true).parse((res, cb) => { const ch: Buffer[] = []; res.on('data', (d: Buffer) => ch.push(d)); res.on('end', () => cb(null, Buffer.concat(ch))); }).expect(200);
    expect(Buffer.compare(dl.body, pdf)).toBe(0);
    expect(dl.headers['content-disposition']).toContain('hdfc-nov26.pdf');

    const rev = await http().post(`/api/v1/journals/${obId}/reverse`).set(as(U.checker)).send({}).expect(422);
    expect(rev.body.code).toBe('ERP-FI-033');
  });
});
