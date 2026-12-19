import {
  Body, Controller, ForbiddenException, Get, HttpCode, Inject, Param, ParseUUIDPipe, Post, Req, Res, UnauthorizedException, UseGuards,
} from '@nestjs/common';
import { Mailer, setupLinkMail } from '../mail';
import { z } from 'zod';
import { AuthGuard, COOKIE, Ctx, authMode, findSession } from '../context';
import { Db, RequestContext } from '../db';
import {
  decrypt, encrypt, hashPassword, newToken, newTotpSecret, passwordProblem, tokenHash, verifyPassword, verifyTotp,
} from './crypto';

const LoginIn = z.object({
  email: z.string().email().max(254),
  password: z.string().min(1).max(256),
  tenantCode: z.string().max(12).optional(),
});
const CodeIn = z.object({ code: z.string().regex(/^\d{6}$/, '6 digits') });
const SetupIn = z.object({ token: z.string().min(20).max(100), password: z.string().max(256) });

const sessionHours = () => Number(process.env.SESSION_HOURS ?? 12);
const cookieSecure = () => process.env.COOKIE_SECURE !== 'false';
const ISSUER = () => process.env.MFA_ISSUER ?? 'ERP';

class AuthError extends UnauthorizedException {
  constructor(code: string, message: string, extra: Record<string, unknown> = {}) { super({ code, message, ...extra }); }
}

function setCookie(res: any, token: string | null) {
  const parts = [
    `${COOKIE}=${token ?? ''}`, 'Path=/', 'HttpOnly', 'SameSite=Strict',
    token ? `Max-Age=${sessionHours() * 3600}` : 'Max-Age=0',
  ];
  if (cookieSecure()) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

@Controller('auth')
export class AuthController {
  constructor(private readonly db: Db) {}

  @Get('mode')
  mode() { return { mode: authMode() }; }

  /** Step 1: email + password. Returns which step comes next. */
  @Post('login')
  @HttpCode(200)
  async login(@Body() body: unknown, @Req() req: any, @Res({ passthrough: true }) res: any) {
    if (authMode() !== 'session') throw new ForbiddenException({ code: 'ERP-AUTH-031', message: 'Sign-in is disabled in dev mode' });
    const b = LoginIn.parse(body);
    const users = (await this.db.pool.query('SELECT * FROM erp.auth_find_user($1, $2)', [b.email, b.tenantCode ?? null])).rows;
    if (users.length > 1) {
      await verifyPassword(b.password, null);   // same timing as a real check
      throw new AuthError('ERP-AUTH-002', 'This email is used in more than one company. Enter your company code.', { needTenant: true });
    }
    const u = users[0];
    const ok = await verifyPassword(b.password, u?.password_hash ?? null);
    if (u && u.locked_until && new Date(u.locked_until) > new Date()) {
      throw new AuthError('ERP-AUTH-003', 'Too many failed attempts. Try again in 15 minutes or ask your admin.');
    }
    if (u) await this.db.pool.query('SELECT erp.auth_record_login($1, $2, $3)', [u.user_id, ok, req.ip ?? null]);
    if (!u || !ok) throw new AuthError('ERP-AUTH-001', 'Email or password is wrong');

    const token = newToken();
    await this.db.pool.query('SELECT erp.auth_create_session($1, $2, $3, $4, $5)',
      [tokenHash(token), u.user_id, req.ip ?? null, req.header('user-agent') ?? '', sessionHours()]);
    setCookie(res, token);
    return { next: !u.needs_mfa ? 'done' : u.mfa_enrolled ? 'mfa' : 'enroll' };
  }

  /** Step 2a (first time): create an authenticator secret. Allowed on a session that has not passed MFA. */
  @Post('mfa/enroll')
  @HttpCode(200)
  async enroll(@Req() req: any) {
    const s = await this.pending(req);
    if (s.row.mfa_enrolled) throw new AuthError('ERP-AUTH-010', 'Second factor already enrolled');
    const me = (await this.db.pool.query('SELECT email FROM erp.auth_find_user_email($1)', [s.row.user_id])).rows[0];
    const secret = newTotpSecret();
    await this.db.pool.query('SELECT erp.auth_set_mfa($1, $2, false)', [s.row.user_id, encrypt(secret)]);
    const label = encodeURIComponent(`${ISSUER()}:${me?.email ?? 'user'}`);
    return {
      secret,
      otpauthUri: `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(ISSUER())}&algorithm=SHA1&digits=6&period=30`,
    };
  }

  /** Step 2b: verify a 6-digit code. Completes enrolment on first use. */
  @Post('mfa/verify')
  @HttpCode(200)
  async verify(@Body() body: unknown, @Req() req: any) {
    const s = await this.pending(req);
    const { code } = CodeIn.parse(body);
    const enc = (await this.db.pool.query('SELECT erp.auth_get_mfa($1) AS s', [s.row.user_id])).rows[0]?.s;
    if (!enc) throw new AuthError('ERP-AUTH-012', 'Set up your authenticator app first');
    if (!verifyTotp(decrypt(enc), code)) {
      await this.db.pool.query('SELECT erp.auth_record_login($1, false, $2)', [s.row.user_id, req.ip ?? null]);
      throw new AuthError('ERP-AUTH-011', 'That code is not right. Check the time on your phone and try again.');
    }
    if (!s.row.mfa_enrolled) await this.db.pool.query('SELECT erp.auth_set_mfa($1, $2, true)', [s.row.user_id, enc]);
    await this.db.pool.query('SELECT erp.auth_session_mfa_passed($1)', [s.hash]);
    return { next: 'done' };
  }

  @Post('logout')
  @HttpCode(200)
  async logout(@Req() req: any, @Res({ passthrough: true }) res: any) {
    const s = await findSession(this.db, req);
    if (s) await this.db.pool.query('SELECT erp.auth_revoke_session($1)', [s.hash]);
    setCookie(res, null);
    return { ok: true };
  }

  /** Set a password from a one-time setup link (invite or reset). */
  @Post('setup')
  @HttpCode(200)
  async setup(@Body() body: unknown) {
    const b = SetupIn.parse(body);
    const t = tokenHash(b.token);
    const who = (await this.db.pool.query('SELECT * FROM erp.auth_setup_token_email($1)', [t])).rows[0];
    if (!who) throw new AuthError('ERP-AUTH-022', 'This link is invalid, used or expired');
    const problem = passwordProblem(b.password, who.email);
    if (problem) throw new AuthError('ERP-AUTH-023', problem);
    await this.db.pool.query('SELECT erp.auth_use_setup_token($1, $2)', [t, await hashPassword(b.password)]);
    return { ok: true, email: who.email };
  }

  private async pending(req: any) {
    if (authMode() !== 'session') throw new ForbiddenException({ code: 'ERP-AUTH-031', message: 'Not available in dev mode' });
    if (req.header('x-erp-request') !== '1') throw new ForbiddenException({ code: 'ERP-AUTH-030', message: 'Missing request header' });
    const s = await findSession(this.db, req);
    if (!s) throw new AuthError('ERP-AUTH-004', 'Please sign in');
    return s;
  }
}

/** Admin: issue a one-time setup link for a user of the same tenant (Super Admin only, checked in the database). */
@Controller('admin/users')
@UseGuards(AuthGuard)
export class AdminUsersController {
  constructor(private readonly db: Db, @Inject('MAILER') private readonly mailer: Mailer | null) {}

  /** Users of the tenant with roles and sign-in status (Super Admin only). */
  @Get()
  list(@Ctx() ctx: RequestContext) {
    return this.db.withContext(ctx, async (c) => {
      const admin = await c.query(`SELECT 1 FROM user_le_role WHERE user_id = current_app_user() AND role = 'super_admin'`);
      if (!admin.rowCount) throw new ForbiddenException({ code: 'ERP-AUTH-021', message: 'Only a Super Admin can manage users' });
      return (await c.query(
        `SELECT u.user_id, u.email, u.display_name, u.active, u.mfa_enrolled_at, u.last_login_at, user_needs_mfa(u.user_id) AS needs_mfa,
                coalesce((SELECT jsonb_agg(jsonb_build_object('le', e.code, 'role', r.role) ORDER BY e.code, r.role)
                            FROM user_le_role r JOIN legal_entity e ON e.le_id = r.le_id WHERE r.user_id = u.user_id), '[]') AS roles
           FROM app_user u ORDER BY u.display_name`)).rows;
    });
  }

  /**
   * Issue a one-time setup link. With a mail provider configured the link is
   * emailed to the user and never returned to the admin; without one, the
   * admin gets the link to pass on. A failed send rolls the link back.
   */
  @Post(':id/setup-link')
  async setupLink(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: any) {
    const purpose: 'invite' | 'reset' = body?.purpose === 'reset' ? 'reset' : 'invite';
    const hours = purpose === 'reset' ? 2 : 72;
    const token = newToken();
    return this.db.withContext(ctx, async (c) => {
      await c.query('SELECT auth_issue_setup_token($1, $2, $3, $4)', [tokenHash(token), id, purpose, hours]);
      if (!this.mailer) return { purpose, sent: false, token, expiresInHours: hours };
      const base = process.env.APP_BASE_URL;
      if (!base) throw new Error('APP_BASE_URL must be set when a mail provider is configured');
      const info = (await c.query(
        `SELECT u.email, u.display_name, t.name AS tenant_name,
                (SELECT display_name FROM app_user WHERE user_id = current_app_user()) AS issued_by
           FROM app_user u JOIN tenant t ON t.tenant_id = u.tenant_id WHERE u.user_id = $1`, [id])).rows[0];
      const url = `${base.replace(/\/$/, '')}/#/setup?token=${token}`;
      await this.mailer.send(setupLinkMail({
        to: info.email, name: info.display_name, tenantName: info.tenant_name, url, purpose, hours, issuedBy: info.issued_by,
      }));
      await c.query(`SELECT write_audit(current_tenant(), 'auth', $1, 'setup_link_emailed', NULL, jsonb_build_object('provider', $2::text, 'purpose', $3::text))`,
        [id, this.mailer.name, purpose]);
      return { purpose, sent: true, to: info.email, expiresInHours: hours };
    });
  }
}
