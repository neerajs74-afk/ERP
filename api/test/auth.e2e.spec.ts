import { execSync } from 'child_process';
import { randomBytes } from 'crypto';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import path from 'path';
import { totp } from '../src/auth/crypto';

const PGHOST = process.env.PGHOST ?? '/tmp/pgt';
const PGPORT = process.env.PGPORT ?? '5433';
const DB = 'erp_auth_test';
const root = path.resolve(__dirname, '../..');
const psql = (args: string) =>
  execSync(`psql -h ${PGHOST} -p ${PGPORT} -U postgres -v ON_ERROR_STOP=1 -q -tA ${args}`, { stdio: 'pipe' }).toString().trim();
const sql = (q: string) => psql(`-d ${DB} -c "${q.replace(/"/g, '\\"')}"`);

const U = {
  maker: '30000000-0000-0000-0000-000000000001',   // accountant: no second factor
  checker: '30000000-0000-0000-0000-000000000002', // approver: no second factor
  senior: '30000000-0000-0000-0000-000000000003',  // finance manager: second factor required
  admin: '30000000-0000-0000-0000-000000000005',   // super admin: second factor required
};
const tok = (who: string) => `setup-token-for-${who}-0123456789abcdef`;
const PW = { maker: 'Kolhu-line-4 mustard!', checker: 'Tank farm 5 at Mathura', senior: 'Peenya packaging 2026', admin: 'Arjun keeps the books' };

let app: INestApplication;
const H = { 'x-erp-request': '1' };

beforeAll(async () => {
  psql(`-c "DROP DATABASE IF EXISTS ${DB} WITH (FORCE)" -c "CREATE DATABASE ${DB}"`);
  for (const f of ['migrations/0001_ledger_core.sql', 'migrations/0002_auth.sql', 'migrations/0003_permissions_numbering_evidence.sql', 'migrations/0004_gst_series_ob_acceptance.sql', 'migrations/0005_org_coding_segments_cc_templates.sql', 'migrations/0006_structured_periods_material_group.sql', 'migrations/0007_material_master.sql', 'migrations/0008_org_master_details.sql', 'migrations/0009_pin_state_check.sql', 'migrations/0010_cost_centre_definitions.sql', 'migrations/0011_group_departments.sql', 'seed/0001_synthetic_abg.sql']) {
    psql(`-d ${DB} -f ${root}/db/${f}`);
  }
  for (const [who, id] of Object.entries(U)) {
    sql(`SELECT erp.auth_issue_setup_token(sha256(convert_to('${tok(who)}','UTF8')), '${id}', 'invite', 72)`);
  }
  Object.assign(process.env, {
    DATABASE_URL: `postgres://erp_app@/${DB}?host=${PGHOST}&port=${PGPORT}`,
    AUTH_MODE: 'session', COOKIE_SECURE: 'false', MFA_KEY: randomBytes(32).toString('base64'),
  });
  const { createApp } = await import('../src/app');
  app = await createApp();
  await app.init();
}, 60000);
afterAll(async () => { await app?.close(); });

describe('Production sign-in', () => {
  const http = () => request(app.getHttpServer());
  let seniorSecret = '';

  it('runs in session mode and hides dev sign-in', async () => {
    await http().get('/api/v1/auth/mode').expect(200, { mode: 'session' });
    const d = await http().get('/api/v1/dev/users?tenant=a0000000-0000-0000-0000-000000000001').expect(403);
    expect(d.body.code).toBe('ERP-AUTH-031');
    const me = await http().get('/api/v1/me').set('x-tenant-id', 'a0000000-0000-0000-0000-000000000001').set('x-user-id', U.maker).expect(401);
    expect(me.body.code).toBe('ERP-AUTH-004');
  });

  it('sets passwords from one-time links, with a policy', async () => {
    const weak = await http().post('/api/v1/auth/setup').send({ token: tok('maker'), password: 'short' }).expect(401);
    expect(weak.body.code).toBe('ERP-AUTH-023');
    const mine = await http().post('/api/v1/auth/setup').send({ token: tok('maker'), password: 'maker-is-my-password' }).expect(401);
    expect(mine.body.message).toMatch(/email name/);
    for (const who of Object.keys(U) as (keyof typeof U)[]) {
      await http().post('/api/v1/auth/setup').send({ token: tok(who), password: PW[who] }).expect(200);
    }
    const reuse = await http().post('/api/v1/auth/setup').send({ token: tok('maker'), password: 'another long password' }).expect(401);
    expect(reuse.body.code).toBe('ERP-AUTH-022');
    expect(sql(`SELECT count(*) FROM erp.app_user WHERE password_hash LIKE 'scrypt$%'`)).toBe('4');
  });

  it('refuses a wrong password with the same message as an unknown email', async () => {
    const a = await http().post('/api/v1/auth/login').send({ email: 'maker@abg.test', password: 'wrong password!!' }).expect(401);
    const b = await http().post('/api/v1/auth/login').send({ email: 'nobody@abg.test', password: 'wrong password!!' }).expect(401);
    expect(a.body).toEqual(b.body);
    expect(a.body.code).toBe('ERP-AUTH-001');
  });

  it('signs a non-admin in with a session cookie; tenant comes from the session', async () => {
    const agent = request.agent(app.getHttpServer());
    const r = await agent.post('/api/v1/auth/login').send({ email: 'MAKER@abg.test', password: PW.maker }).expect(200);
    expect(r.body.next).toBe('done');
    const cookie = r.headers['set-cookie'][0];
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Strict/);
    const me = await agent.get('/api/v1/me').set('x-tenant-id', 'a0000000-0000-0000-0000-000000000002').expect(200);
    expect(me.body.tenant_code).toBe('ABG');
    expect(me.body.display_name).toBe('Asha Maker');

    // state-changing calls need the request header
    const body = { leCode: 'XYZL', docDate: '2026-12-05', postingDate: '2026-12-05',
      lines: [{ accountCode: '500100', dc: 'D', amount: 1000, businessPlaceCode: 'XYZ-UP', profitCentreCode: '03XZAC', costCentreCode: '03XZACA01' },
              { accountCode: '100100', dc: 'C', amount: 1000, businessPlaceCode: 'XYZ-UP', profitCentreCode: '03XZAC' }] };
    const noHdr = await agent.post('/api/v1/journals').send(body).expect(403);
    expect(noHdr.body.code).toBe('ERP-AUTH-030');
    const j = await agent.post('/api/v1/journals').set(H).send(body).expect(201);
    expect(j.body.created_by).toBe(U.maker);

    await agent.post('/api/v1/auth/logout').expect(200);
    await agent.get('/api/v1/me').expect(401);
  });

  it('makes a finance manager enrol an authenticator, then asks for a code each sign-in', async () => {
    const agent = request.agent(app.getHttpServer());
    const r = await agent.post('/api/v1/auth/login').send({ email: 'fm@abg.test', password: PW.senior }).expect(200);
    expect(r.body.next).toBe('enroll');
    const blocked = await agent.get('/api/v1/me').expect(401);
    expect(blocked.body.code).toBe('ERP-AUTH-005');
    expect(blocked.body.next).toBe('enroll');

    const e = await agent.post('/api/v1/auth/mfa/enroll').set(H).expect(200);
    expect(e.body.otpauthUri).toMatch(/^otpauth:\/\/totp\/ERP%3Afm%40abg\.test\?secret=/);
    seniorSecret = e.body.secret;
    expect(sql(`SELECT mfa_secret_enc LIKE 'v1.%' AND mfa_secret_enc NOT LIKE '%${seniorSecret}%' FROM erp.app_user WHERE user_id='${U.senior}'`)).toBe('t');

    const bad = await agent.post('/api/v1/auth/mfa/verify').set(H).send({ code: '000000' }).expect(401);
    expect(bad.body.code).toBe('ERP-AUTH-011');
    await agent.post('/api/v1/auth/mfa/verify').set(H).send({ code: totp(seniorSecret) }).expect(200);
    await agent.get('/api/v1/me').expect(200);
    const again = await agent.post('/api/v1/auth/mfa/enroll').set(H).expect(401);
    expect(again.body.code).toBe('ERP-AUTH-010');

    const second = request.agent(app.getHttpServer());
    const r2 = await second.post('/api/v1/auth/login').send({ email: 'fm@abg.test', password: PW.senior }).expect(200);
    expect(r2.body.next).toBe('mfa');
    await second.get('/api/v1/me').expect(401);
    await second.post('/api/v1/auth/mfa/verify').set(H).send({ code: totp(seniorSecret) }).expect(200);
    await second.get('/api/v1/me').expect(200);
  });

  it('locks an account after 5 failed attempts', async () => {
    for (let i = 0; i < 5; i++) {
      await http().post('/api/v1/auth/login').send({ email: 'checker@abg.test', password: `wrong guess ${i}` }).expect(401);
    }
    const locked = await http().post('/api/v1/auth/login').send({ email: 'checker@abg.test', password: PW.checker }).expect(401);
    expect(locked.body.code).toBe('ERP-AUTH-003');
    sql(`UPDATE erp.app_user SET locked_until = NULL, failed_logins = 0 WHERE user_id = '${U.checker}'`);
    await http().post('/api/v1/auth/login').send({ email: 'checker@abg.test', password: PW.checker }).expect(200);
  });

  it('ends idle sessions', async () => {
    const agent = request.agent(app.getHttpServer());
    await agent.post('/api/v1/auth/login').send({ email: 'checker@abg.test', password: PW.checker }).expect(200);
    await agent.get('/api/v1/me').expect(200);
    sql(`UPDATE erp.user_session SET last_seen_at = now() - interval '31 minutes' WHERE user_id = '${U.checker}' AND revoked_at IS NULL`);
    await agent.get('/api/v1/me').expect(401);
  });

  it('lets only a Super Admin issue setup links, and a reset revokes sessions', async () => {
    const maker = request.agent(app.getHttpServer());
    await maker.post('/api/v1/auth/login').send({ email: 'maker@abg.test', password: PW.maker }).expect(200);
    const denied = await maker.post(`/api/v1/admin/users/${U.checker}/setup-link`).set(H).send({}).expect(422);
    expect(denied.body.code).toBe('ERP-AUTH-021');

    const admin = request.agent(app.getHttpServer());
    const r = await admin.post('/api/v1/auth/login').send({ email: 'admin@abg.test', password: PW.admin }).expect(200);
    expect(r.body.next).toBe('enroll');
    const e = await admin.post('/api/v1/auth/mfa/enroll').set(H).expect(200);
    await admin.post('/api/v1/auth/mfa/verify').set(H).send({ code: totp(e.body.secret) }).expect(200);
    const users = await admin.get('/api/v1/admin/users').expect(200);
    expect(users.body.find((x: any) => x.user_id === U.senior).mfa_enrolled_at).not.toBeNull();
    await maker.get('/api/v1/admin/users').expect(403);
    const link = await admin.post(`/api/v1/admin/users/${U.maker}/setup-link`).set(H).send({ purpose: 'reset' }).expect(201);
    expect(link.body.expiresInHours).toBe(2);

    await http().post('/api/v1/auth/setup').send({ token: link.body.token, password: 'a brand new long passphrase' }).expect(200);
    await maker.get('/api/v1/me').expect(401);   // old session revoked by the reset
    await http().post('/api/v1/auth/login').send({ email: 'maker@abg.test', password: 'a brand new long passphrase' }).expect(200);
  });

  it('audits sign-ins without copying secrets', async () => {
    const counts = sql(`SELECT string_agg(action || '=' || n, ',' ORDER BY action) FROM (SELECT action, count(*) n FROM erp.audit_event WHERE table_name = 'auth' GROUP BY action) x`);
    expect(counts).toMatch(/login_failed=\d+/);
    expect(counts).toMatch(/login_success=\d+/);
    expect(counts).toMatch(/mfa_enrolled=2/);
    expect(counts).toMatch(/password_set=5/);
    expect(sql(`SELECT count(*) FROM erp.audit_event WHERE coalesce(after_val, '{}') ? 'password_hash' OR coalesce(before_val, '{}') ? 'password_hash' OR coalesce(after_val, '{}') ? 'mfa_secret_enc'`)).toBe('0');
    expect(sql(`SELECT erp.verify_audit_chain('a0000000-0000-0000-0000-000000000001') IS NULL`)).toBe('t');
  });

  it('keeps credential columns away from the app login', async () => {
    const out = execSync(`psql -h ${PGHOST} -p ${PGPORT} -U erp_app -d ${DB} -tA -c "SELECT password_hash FROM erp.app_user LIMIT 1" 2>&1 || true`).toString();
    expect(out).toMatch(/permission denied/);
    const out2 = execSync(`psql -h ${PGHOST} -p ${PGPORT} -U erp_app -d ${DB} -tA -c "SELECT count(*) FROM erp.user_session" 2>&1 || true`).toString();
    expect(out2).toMatch(/permission denied/);
  });
});
