import {
  CanActivate, createParamDecorator, ExecutionContext, Injectable, UnauthorizedException,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { Db, RequestContext } from './db';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Phase 0 authentication.
 * AUTH_MODE=dev: the caller names tenant and user in X-Tenant-Id / X-User-Id
 * headers (local development and the synthetic test tenant only).
 * Production sign-in (OIDC with MFA for admins, BRD B03) replaces this guard;
 * everything downstream only sees RequestContext.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly db: Db) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest();
    if ((process.env.AUTH_MODE ?? 'dev') !== 'dev') {
      throw new UnauthorizedException('Production sign-in is not configured yet');
    }
    const tenantId = req.header('x-tenant-id');
    const userId = req.header('x-user-id');
    if (!UUID.test(tenantId ?? '') || !UUID.test(userId ?? '')) {
      throw new UnauthorizedException('X-Tenant-Id and X-User-Id headers are required');
    }
    const ctx: RequestContext = {
      tenantId, userId, requestId: req.header('x-request-id') ?? randomUUID(), clientIp: req.ip,
    };
    const ok = await this.db.withContext(ctx, async (c) =>
      (await c.query('SELECT 1 FROM app_user WHERE user_id = $1 AND active', [userId])).rowCount === 1);
    if (!ok) throw new UnauthorizedException('Unknown or inactive user for this tenant');
    req.ctx = ctx;
    return true;
  }
}

export const Ctx = createParamDecorator((_: unknown, context: ExecutionContext): RequestContext =>
  context.switchToHttp().getRequest().ctx);
