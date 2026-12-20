import {
  CanActivate, createParamDecorator, ExecutionContext, ForbiddenException, Injectable, UnauthorizedException,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { tokenHash } from './auth/crypto';
import { Db, RequestContext } from './db';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const COOKIE = 'erp_session';
export const authMode = () => (process.env.AUTH_MODE ?? 'session') as 'session' | 'dev';
export const idleMinutes = () => Number(process.env.SESSION_IDLE_MINUTES ?? 30);

export function readCookie(req: any, name = COOKIE): string | null {
  const raw: string = req.headers?.cookie ?? '';
  for (const part of raw.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return null;
}

export interface SessionRow { tenant_id: string; user_id: string; mfa_passed: boolean; needs_mfa: boolean; mfa_enrolled: boolean }

/** Look up the caller's session. Runs through auth_check_session (no tenant known yet). */
export async function findSession(db: Db, req: any): Promise<{ row: SessionRow; hash: Buffer } | null> {
  const token = readCookie(req);
  if (!token || token.length > 100) return null;
  const hash = tokenHash(token);
  const r = await db.pool.query('SELECT * FROM erp.auth_check_session($1, $2)', [hash, idleMinutes()]);
  return r.rowCount === 1 ? { row: r.rows[0], hash } : null;
}

/**
 * AUTH_MODE=session (default): an httpOnly session cookie set by /auth/login.
 *   The tenant comes from the session, never from the request. Users who need
 *   a second factor are refused until they pass it. State-changing requests
 *   must carry X-ERP-Request (blocks cross-site form posts).
 * AUTH_MODE=dev: X-Tenant-Id / X-User-Id headers, for local work and tests only.
 */
/** The reason a user gives for a change that may need approval (header, URI-encoded, at most 400 characters). */
function changeReasonOf(h: string | undefined): string {
  if (!h) return '';
  try { return decodeURIComponent(h).trim().slice(0, 400); } catch { return ''; }
}

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly db: Db) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest();
    const requestId = req.header('x-request-id') ?? randomUUID();
    const changeReason = changeReasonOf(req.header('x-change-reason'));

    if (authMode() === 'dev') {
      const tenantId = req.header('x-tenant-id');
      const userId = req.header('x-user-id');
      if (!UUID.test(tenantId ?? '') || !UUID.test(userId ?? '')) {
        throw new UnauthorizedException({ code: 'ERP-AUTH-000', message: 'X-Tenant-Id and X-User-Id headers are required' });
      }
      const ctx: RequestContext = { tenantId, userId, requestId, clientIp: req.ip, changeReason };
      const ok = await this.db.withContext(ctx, async (c) =>
        (await c.query('SELECT 1 FROM app_user WHERE user_id = $1 AND active', [userId])).rowCount === 1);
      if (!ok) throw new UnauthorizedException({ code: 'ERP-AUTH-000', message: 'Unknown or inactive user for this tenant' });
      req.ctx = ctx;
      return true;
    }

    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.header('x-erp-request') !== '1') {
      throw new ForbiddenException({ code: 'ERP-AUTH-030', message: 'Missing request header' });
    }
    const s = await findSession(this.db, req);
    if (!s) throw new UnauthorizedException({ code: 'ERP-AUTH-004', message: 'Please sign in' });
    if (s.row.needs_mfa && !s.row.mfa_passed) {
      throw new UnauthorizedException({ code: 'ERP-AUTH-005', message: 'Second factor required', next: s.row.mfa_enrolled ? 'mfa' : 'enroll' });
    }
    req.ctx = { tenantId: s.row.tenant_id, userId: s.row.user_id, requestId, clientIp: req.ip, changeReason } as RequestContext;
    return true;
  }
}

export const Ctx = createParamDecorator((_: unknown, context: ExecutionContext): RequestContext =>
  context.switchToHttp().getRequest().ctx);
