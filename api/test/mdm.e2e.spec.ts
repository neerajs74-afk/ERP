import { execSync } from 'child_process';
import path from 'path';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { dbFiles } from './dbfiles';

const PGHOST = process.env.PGHOST ?? '/tmp/pgt';
const PGPORT = process.env.PGPORT ?? '5433';
const DB = 'erp_mdm_test';
const root = path.resolve(__dirname, '../..');
const psql = (args: string) =>
  execSync(`psql -h ${PGHOST} -p ${PGPORT} -U postgres -v ON_ERROR_STOP=1 -q -tA ${args}`, { stdio: 'pipe' }).toString().trim();
const T = 'a0000000-0000-0000-0000-000000000001';
const U = { maker: '30000000-0000-0000-0000-000000000001', fc: '30000000-0000-0000-0000-000000000004',
            mdm: '30000000-0000-0000-0000-000000000006', ctl: '30000000-0000-0000-0000-000000000007' };
const as = (u: string) => ({ 'x-tenant-id': T, 'x-user-id': u });

let app: INestApplication;
beforeAll(async () => {
  psql(`-c "DROP DATABASE IF EXISTS ${DB} WITH (FORCE)" -c "CREATE DATABASE ${DB}"`);
  for (const f of dbFiles(root)) {
    psql(`-d ${DB} -f ${root}/db/${f}`);
  }
  Object.assign(process.env, { DATABASE_URL: `postgres://erp_app@/${DB}?host=${PGHOST}&port=${PGPORT}`, AUTH_MODE: 'dev', MAIL_PROVIDER: 'none' });
  const { createApp } = await import('../src/app');
  app = await createApp();
  await app.init();
}, 60000);
afterAll(async () => { await app?.close(); });

describe('Master-data governance: requests, record types, validity, history, retention', () => {
  const http = () => request(app.getHttpServer());

  it('deletes only by request of the ERP MDM Manager and approval of the ERP Controller', async () => {
    await http().post('/api/v1/org/segments/unit').set(as(U.fc)).send({ code: 'Z', name: 'Spare', description: 'Unused test segment' }).expect(201);
    const noReason = await http().delete('/api/v1/org/segments/unit/Z').set(as(U.mdm)).send({}).expect(400);
    expect(noReason.body.code).toBe('ERP-REQ-001');
    const notMdm = await http().delete('/api/v1/org/segments/unit/Z').set(as(U.fc)).send({ reason: 'Not needed now' }).expect(422);
    expect(notMdm.body.code).toBe('ERP-MDM-003');
    const req = await http().delete('/api/v1/org/segments/unit/Z').set(as(U.mdm)).send({ reason: 'Not needed now' }).expect(200);
    expect(req.body).toMatchObject({ requested: true, request: { recordType: 'segment', code: 'Z', status: 'pending' } });
    const id = req.body.request.id;
    const self = await http().post(`/api/v1/mdm/requests/${id}/approve`).set(as(U.mdm)).send({}).expect(422);
    expect(self.body.code).toBe('ERP-MDM-008');
    let list = await http().get('/api/v1/mdm/requests?status=pending').set(as(U.ctl)).expect(200);
    expect(list.body[0]).toMatchObject({ record_code: 'Z', requested_by: 'Meera MDM Manager', status: 'pending' });
    const noNote = await http().post(`/api/v1/mdm/requests/${id}/reject`).set(as(U.ctl)).send({}).expect(422);
    expect(noNote.body.code).toBe('ERP-MDM-009');
    await http().post(`/api/v1/mdm/requests/${id}/reject`).set(as(U.ctl)).send({ note: 'Keep for the new business' }).expect(201);
    const again = await http().post('/api/v1/mdm/requests').set(as(U.mdm))
      .send({ recordType: 'segment', code: 'Z', action: 'delete', reason: 'Business dropped' }).expect(201);
    const ok = await http().post(`/api/v1/mdm/requests/${again.body.id}/approve`).set(as(U.ctl)).send({ note: 'Agreed' }).expect(201);
    expect(ok.body).toMatchObject({ status: 'approved', record_code: 'Z' });
    list = await http().get('/api/v1/mdm/requests').set(as(U.maker)).expect(200);
    expect(list.body.filter((r: any) => r.record_code === 'Z').map((r: any) => r.status)).toEqual(['approved', 'rejected']);
    const hist = await http().get('/api/v1/mdm/history/segment/Z').set(as(U.maker)).expect(200);
    expect(hist.body.some((h: any) => h.action === 'delete' && h.request_no === again.body.no && h.by_user === 'Rohan ERP Controller')).toBe(true);
    // a requester can cancel their own pending request
    await http().post('/api/v1/org/segments/unit').set(as(U.fc)).send({ code: 'Y', name: 'Spare 2', description: 'Second unused segment' }).expect(201);
    const c = await http().delete('/api/v1/org/segments/unit/Y').set(as(U.mdm)).send({ reason: 'Not needed now' }).expect(200);
    await http().post(`/api/v1/mdm/requests/${c.body.request.id}/cancel`).set(as(U.ctl)).expect(422);
    const cancelled = await http().post(`/api/v1/mdm/requests/${c.body.request.id}/cancel`).set(as(U.mdm)).expect(201);
    expect(cancelled.body.status).toBe('cancelled');
  });

  it('keeps the record-type register, changeable only by the ERP Controller', async () => {
    const p = await http().get('/api/v1/mdm/policies').set(as(U.fc)).expect(200);
    expect(p.body.recordTypes.length).toBeGreaterThanOrEqual(11);
    expect(p.body.policies.find((x: any) => x.record_type === 'plant' && x.action === 'delete')).toMatchObject({ authority: 'second_person', approve_perm: 'master.approve' });
    expect(p.body.policies.find((x: any) => x.record_type === 'plant' && x.action === 'create')).toMatchObject({ authority: 'single' });
    expect(p.body.canChange).toBe(false);
    const no = await http().put('/api/v1/mdm/policies/plant/delete').set(as(U.fc)).send({ allowed: true, authority: 'single', reason: 'Small group' }).expect(422);
    expect(no.body.code).toBe('ERP-MDM-010');
    // a change is provisional until its follow-up actions are cleared; the old setting stays meanwhile
    const ch = await http().put('/api/v1/mdm/policies/plant/delete').set(as(U.ctl)).send({ allowed: true, authority: 'single', reason: 'Small group, keep it simple' }).expect(200);
    expect(ch.body.status).toBe('provisional');
    const again = await http().put('/api/v1/mdm/policies/plant/delete').set(as(U.ctl)).send({ allowed: false, authority: 'single', reason: 'Stop it' }).expect(422);
    expect(again.body.code).toBe('ERP-MDM-012');
    let list = await http().get('/api/v1/mdm/policy-changes').set(as(U.fc)).expect(200);
    const c0 = list.body.find((x: any) => x.id === ch.body.id);
    expect(c0.followups.filter((f: any) => f.kind === 'user_review').map((f: any) => f.user_name)).toEqual(['Meera MDM Manager', 'Rohan ERP Controller']);
    let pol = await http().get('/api/v1/mdm/policies').set(as(U.fc)).expect(200);
    expect(pol.body.policies.find((x: any) => x.record_type === 'plant' && x.action === 'delete').authority).toBe('second_person');
    expect(pol.body.provisional).toContainEqual(expect.objectContaining({ record_type: 'plant', action: 'delete', to_authority: 'single' }));
    for (const f of c0.followups.filter((x: any) => !x.cleared && !x.auto)) {
      await http().post(`/api/v1/mdm/followups/${f.id}/clear`).set(as(U.ctl)).send({ note: 'Roles confirmed' }).expect(201);
    }
    list = await http().get('/api/v1/mdm/policy-changes').set(as(U.fc)).expect(200);
    expect(list.body.find((x: any) => x.id === ch.body.id).status).toBe('effective');
    pol = await http().get('/api/v1/mdm/policies').set(as(U.fc)).expect(200);
    expect(pol.body.policies.find((x: any) => x.record_type === 'plant' && x.action === 'delete').authority).toBe('single');
  });

  it('keeps validity dates that roll over, and shows field-level history', async () => {
    const v = await http().put('/api/v1/org/cost-centres/02XZKEA01/validity').set(as(U.fc)).send({ validTo: '2026-03-31', renew: 'yearly' }).expect(200);
    expect(v.body).toMatchObject({ valid_to: '2026-03-31', renew: 'yearly' });
    const r = await http().post('/api/v1/org/validity/rollover').set(as(U.fc)).send({ asOf: '2026-12-20' }).expect(201);
    expect(r.body).toContainEqual({ object: 'cost_centre', code: '02XZKEA01', valid_to: '2027-03-31' });
    const h = await http().get('/api/v1/mdm/history/cost_centre/02XZKEA01').set(as(U.maker)).expect(200);
    expect(h.body.filter((x: any) => x.field === 'valid_to').map((x: any) => x.new_value)).toEqual(['2027-03-31', '2026-03-31']);
    expect(h.body[0]).toMatchObject({ by_user: 'Farhan Controller' });
    const ret = await http().get('/api/v1/mdm/retention').set(as(U.maker)).expect(200);
    expect(ret.body.governing.years_after_year_end).toBe(8);
  });

  it('refuses deactivation while unposted documents remain', async () => {
    psql(`-d ${DB} -c "SET app.tenant_id = '${T}'; SET app.user_id = '${U.maker}';
      INSERT INTO erp.journal_header (doc_id, tenant_id, le_id, doc_type, doc_date, posting_date, doc_currency, created_by)
        VALUES ('99999999-0000-0000-0000-000000000002', '${T}', 'b0000000-0000-0000-0000-000000000001', 'JV', '2026-12-15', '2026-12-15', 'INR', '${U.maker}');
      INSERT INTO erp.journal_line (tenant_id, doc_id, line_no, le_id, account_id, dc, amount_doc, bplace_id, pc_id, cc_id)
        SELECT '${T}', '99999999-0000-0000-0000-000000000002', 1, 'b0000000-0000-0000-0000-000000000001', account_id, 'D', 10,
               (SELECT bplace_id FROM erp.business_place WHERE code = 'XYZ-KA'), (SELECT pc_id FROM erp.profit_centre WHERE code = '02XZKE'),
               (SELECT cc_id FROM erp.cost_centre WHERE code = '02XZKEH02') FROM erp.gl_account WHERE code = '500300';"`);
    const r = await http().post('/api/v1/org/cost-centres/02XZKEH02/active').set(as(U.fc)).send({ active: false }).expect(422);
    expect(r.body.code).toBe('ERP-ORG-053');
    expect(r.body.message).toMatch(/1 unposted document/);
  });

  it('sends sensitive changes for approval once edits need a second person, keeping the current values live', async () => {
    // switch cost-centre edits to maker / checker through the controlled route (0019)
    const ch = await http().put('/api/v1/mdm/policies/cost_centre/edit').set(as(U.ctl)).send({ allowed: true, authority: 'second_person', reason: 'Cost centre changes need a checker' }).expect(200);
    let list = await http().get('/api/v1/mdm/policy-changes').set(as(U.ctl)).expect(200);
    for (const f of list.body.find((x: any) => x.id === ch.body.id).followups.filter((x: any) => !x.cleared && !x.auto)) {
      await http().post(`/api/v1/mdm/followups/${f.id}/clear`).set(as(U.ctl)).send({ note: 'Roles split' }).expect(201);
    }
    list = await http().get('/api/v1/mdm/policy-changes').set(as(U.ctl)).expect(200);
    expect(list.body.find((x: any) => x.id === ch.body.id).status).toBe('effective');

    const cc = psql(`-d ${DB} -c "SELECT code FROM erp.cost_centre ORDER BY code LIMIT 1"`);
    const noReason = await http().put(`/api/v1/org/cost-centres/${cc}/validity`).set(as(U.mdm)).send({ validTo: '2030-03-31' }).expect(422);
    expect(noReason.body.code).toBe('ERP-MDM-021');
    const sent = await http().put(`/api/v1/org/cost-centres/${cc}/validity`).set({ ...as(U.mdm), 'x-change-reason': encodeURIComponent('Closes with the line in FY 2029-30') })
      .send({ validTo: '2030-03-31' }).expect(200);
    expect(sent.body.approvalRequested).toEqual([expect.objectContaining({ action: 'edit', fields: 'Valid to' })]);
    expect(sent.body.valid_to).toBeNull();                           // the approved (current) value stays live
    const rq = (await http().get('/api/v1/mdm/requests').set(as(U.ctl)).expect(200)).body.find((r: any) => r.no === sent.body.approvalRequested[0].no);
    expect(rq).toEqual(expect.objectContaining({ action: 'edit', fields: 'Valid to', status: 'pending' }));
    expect(rq.payload.valid_to.new).toBe('2030-03-31');
    await http().post(`/api/v1/mdm/requests/${rq.id}/approve`).set(as(U.ctl)).send({}).expect(201);
    expect(psql(`-d ${DB} -c "SELECT valid_to FROM erp.cost_centre WHERE code = '${cc}'"`)).toBe('2030-03-31');

    const fields = await http().get('/api/v1/mdm/fields').set(as(U.fc)).expect(200);
    expect(fields.body).toContainEqual({ record_type: 'legal_entity', field: 'name', label: 'Legal name', sensitive: true });
    const gaps = await http().get('/api/v1/mdm/serial-gaps').set(as(U.fc)).expect(200);
    expect(gaps.body).toContainEqual(expect.objectContaining({ record_type: 'segment', code: 'Z' }));     // deleted in the first test
  });
});
