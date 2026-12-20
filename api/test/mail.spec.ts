import { execSync } from 'child_process';
import path from 'path';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { BrevoMailer, LogMailer, mailerFromEnv, setupLinkMail } from '../src/mail';

describe('Brevo mailer', () => {
  const msg = setupLinkMail({ to: 'asha@abg.test', name: 'Asha <Maker>', tenantName: 'AB Group', url: 'https://erp.example/#/setup?token=abc',
    purpose: 'invite', hours: 72, issuedBy: 'Arjun Admin' });

  it('sends the documented request shape', async () => {
    const calls: any[] = [];
    const fake: any = async (url: string, init: any) => { calls.push({ url, init }); return { ok: true, json: async () => ({ messageId: '<m1@brevo>' }) }; };
    const r = await new BrevoMailer('key-123', 'no-reply@erp.example', 'ERP', fake).send(msg);
    expect(r.id).toBe('<m1@brevo>');
    expect(calls[0].url).toBe('https://api.brevo.com/v3/smtp/email');
    expect(calls[0].init.headers['api-key']).toBe('key-123');
    const body = JSON.parse(calls[0].init.body);
    expect(body.sender).toEqual({ email: 'no-reply@erp.example', name: 'ERP' });
    expect(body.to).toEqual([{ email: 'asha@abg.test', name: 'Asha <Maker>' }]);
    expect(body.subject).toBe("You're invited to AB Group on ERP");
    expect(body.htmlContent).toContain('Asha &lt;Maker&gt;');          // escaped
    expect(body.textContent).toContain('https://erp.example/#/setup?token=abc');
    expect(body.tags).toEqual(['invite']);
  });

  it('raises ERP-MAIL-001 without echoing the key', async () => {
    const fake: any = async () => ({ ok: false, status: 401, text: async () => '{"code":"unauthorized"}' });
    await expect(new BrevoMailer('secret-key', 'a@b.c', 'ERP', fake).send(msg)).rejects.toThrow(/ERP-MAIL-001.*401/);
    await expect(new BrevoMailer('secret-key', 'a@b.c', 'ERP', fake).send(msg)).rejects.not.toThrow(/secret-key/);
  });

  it('is chosen by configuration', () => {
    const keep = { ...process.env };
    process.env.MAIL_PROVIDER = 'none'; expect(mailerFromEnv()).toBeNull();
    process.env.MAIL_PROVIDER = 'log'; expect(mailerFromEnv()?.name).toBe('log');
    process.env.MAIL_PROVIDER = 'brevo'; delete process.env.BREVO_API_KEY;
    expect(() => mailerFromEnv()).toThrow(/BREVO_API_KEY/);
    process.env.BREVO_API_KEY = 'k'; process.env.MAIL_FROM = 'a@b.c'; expect(mailerFromEnv()?.name).toBe('brevo');
    process.env = keep;
  });
});

// ---------------------------------------------------------------- end to end with the log mailer
const PGHOST = process.env.PGHOST ?? '/tmp/pgt';
const PGPORT = process.env.PGPORT ?? '5433';
const DB = 'erp_mail_test';
const root = path.resolve(__dirname, '../..');
const psql = (args: string) =>
  execSync(`psql -h ${PGHOST} -p ${PGPORT} -U postgres -v ON_ERROR_STOP=1 -q -tA ${args}`, { stdio: 'pipe' }).toString().trim();
const T = 'a0000000-0000-0000-0000-000000000001';
const ADMIN = '30000000-0000-0000-0000-000000000005';
const CHECKER = '30000000-0000-0000-0000-000000000002';

describe('Setup links by email', () => {
  let app: INestApplication;
  const admin = { 'x-tenant-id': T, 'x-user-id': ADMIN };

  beforeAll(async () => {
    psql(`-c "DROP DATABASE IF EXISTS ${DB} WITH (FORCE)" -c "CREATE DATABASE ${DB}"`);
    for (const f of ['migrations/0001_ledger_core.sql', 'migrations/0002_auth.sql', 'migrations/0003_permissions_numbering_evidence.sql', 'migrations/0004_gst_series_ob_acceptance.sql', 'migrations/0005_org_coding_segments_cc_templates.sql', 'migrations/0006_structured_periods_material_group.sql', 'migrations/0007_material_master.sql', 'migrations/0008_org_master_details.sql', 'migrations/0009_pin_state_check.sql', 'migrations/0010_cost_centre_definitions.sql', 'migrations/0011_group_departments.sql', 'seed/0001_synthetic_abg.sql']) psql(`-d ${DB} -f ${root}/db/${f}`);
    Object.assign(process.env, {
      DATABASE_URL: `postgres://erp_app@/${DB}?host=${PGHOST}&port=${PGPORT}`,
      AUTH_MODE: 'dev', MAIL_PROVIDER: 'log', APP_BASE_URL: 'https://erp.example/',
    });
    const { createApp } = await import('../src/app');
    app = await createApp();
    await app.init();
  }, 60000);
  afterAll(async () => { await app?.close(); });

  it('emails an invite instead of showing the link, and the link sets a password', async () => {
    LogMailer.outbox = [];
    const r = await request(app.getHttpServer()).post(`/api/v1/admin/users/${CHECKER}/setup-link`).set(admin).send({ purpose: 'invite' }).expect(201);
    expect(r.body).toEqual({ purpose: 'invite', sent: true, to: 'checker@abg.test', expiresInHours: 72 });
    expect(r.body.token).toBeUndefined();
    expect(LogMailer.outbox).toHaveLength(1);
    const m = LogMailer.outbox[0];
    expect(m.to).toBe('checker@abg.test');
    expect(m.subject).toBe("You're invited to AB Group (synthetic) on ERP");
    expect(m.text).toContain('Arjun Admin has set up an ERP account for you');
    const token = /#\/setup\?token=([\w-]+)/.exec(m.text)![1];
    expect(m.text).toContain('https://erp.example/#/setup?token=');
    await request(app.getHttpServer()).post('/api/v1/auth/setup').send({ token, password: 'Tank farm 5 at Mathura' }).expect(200);
    expect(psql(`-d ${DB} -c "SELECT count(*) FROM erp.audit_event WHERE action = 'setup_link_emailed'"`)).toBe('1');
  });

  it('rolls the link back when the email cannot be sent', async () => {
    const before = psql(`-d ${DB} -c "SELECT count(*) FROM erp.setup_token"`);
    const orig = LogMailer.prototype.send;
    LogMailer.prototype.send = async () => { throw new Error('ERP-MAIL-001: provider down'); };
    try {
      const r = await request(app.getHttpServer()).post(`/api/v1/admin/users/${CHECKER}/setup-link`).set(admin).send({ purpose: 'reset' }).expect(422);
      expect(r.body.code).toBe('ERP-MAIL-001');
    } finally { LogMailer.prototype.send = orig; }
    expect(psql(`-d ${DB} -c "SELECT count(*) FROM erp.setup_token"`)).toBe(before);
  });
});
