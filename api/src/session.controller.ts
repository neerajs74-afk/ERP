import { Controller, ForbiddenException, Get, Query, UseGuards } from '@nestjs/common';
import { AuthGuard, Ctx, authMode } from './context';
import { Db, RequestContext } from './db';

/** Who am I, and what may I do in each LE. */
@Controller()
@UseGuards(AuthGuard)
export class SessionController {
  constructor(private readonly db: Db) {}

  @Get('me')
  me(@Ctx() ctx: RequestContext) {
    return this.db.withContext(ctx, async (c) => {
      const u = (await c.query(
        `SELECT u.user_id, u.email, u.display_name, t.code AS tenant_code, t.name AS tenant_name, t.group_currency
           FROM app_user u JOIN tenant t ON t.tenant_id = u.tenant_id WHERE u.user_id = current_app_user()`)).rows[0];
      const roles = (await c.query(
        `SELECT e.code AS le_code, e.name AS le_name, e.jv_threshold_inr, e.approval_mode, e.migration_locked,
                array_agg(r.role ORDER BY r.role) AS roles, user_perms(current_app_user(), e.le_id) AS permissions
           FROM user_le_role r JOIN legal_entity e ON e.le_id = r.le_id
          WHERE r.user_id = current_app_user()
          GROUP BY e.le_id, e.code, e.name, e.jv_threshold_inr, e.approval_mode, e.migration_locked ORDER BY e.code`)).rows;
      return { ...u, roles };
    });
  }

  /** Lookup lists for one LE: everything a journal line can reference. */
  @Get('lookups')
  lookups(@Ctx() ctx: RequestContext, @Query('le') le: string) {
    return this.db.withContext(ctx, async (c) => {
      const q = async (sql: string) => (await c.query(sql, [le])).rows;
      const [accounts, businessPlaces, profitCentres, costCentres, partners] = await Promise.all([
        q(`SELECT a.code, a.name, a.is_pnl, x.recon FROM gl_account a
             JOIN gl_account_le x ON x.account_id = a.account_id JOIN legal_entity e ON e.le_id = x.le_id
            WHERE e.code = $1 AND NOT x.posting_blocked AND NOT x.is_ob_clearing ORDER BY a.code`),
        q(`SELECT b.code, b.name, b.gstin FROM business_place b JOIN legal_entity e ON e.le_id = b.le_id
            WHERE e.code = $1 ORDER BY b.code`),
        q(`SELECT p.code, p.name FROM profit_centre p JOIN profit_centre_le x ON x.pc_id = p.pc_id
             JOIN legal_entity e ON e.le_id = x.le_id WHERE e.code = $1 AND NOT p.blocked ORDER BY p.code`),
        q(`SELECT c.code, c.name, p.code AS profit_centre_code FROM cost_centre c
             JOIN profit_centre p ON p.pc_id = c.pc_id JOIN legal_entity e ON e.le_id = c.le_id
            WHERE e.code = $1 AND NOT c.blocked ORDER BY c.code`),
        q(`SELECT b.code, b.name, r.role FROM business_partner b JOIN bp_le_role r ON r.bp_id = b.bp_id
             JOIN legal_entity e ON e.le_id = r.le_id WHERE e.code = $1 AND NOT r.posting_block ORDER BY b.code, r.role`),
      ]);
      return { accounts, businessPlaces, profitCentres, costCentres, partners };
    });
  }
}

/**
 * Development only: lists the users of a tenant so the dev sign-in screen can
 * offer them. Refused unless AUTH_MODE=dev.
 */
@Controller('dev')
export class DevController {
  constructor(private readonly db: Db) {}

  @Get('users')
  async users(@Query('tenant') tenant: string) {
    if (authMode() !== 'dev') throw new ForbiddenException({ code: 'ERP-AUTH-031', message: 'Dev sign-in is disabled' });
    if (!/^[0-9a-f-]{36}$/i.test(tenant ?? '')) return [];
    const c = await this.db.pool.connect();
    try {
      await c.query('BEGIN');
      await c.query(`SELECT set_config('search_path','erp, public',true), set_config('app.tenant_id',$1,true)`, [tenant]);
      const r = await c.query(
        `SELECT u.user_id, u.display_name, u.email,
                (SELECT string_agg(DISTINCT role::text, ', ') FROM user_le_role WHERE user_id = u.user_id) AS roles
           FROM app_user u WHERE u.active ORDER BY u.email`);
      await c.query('COMMIT');
      return r.rows;
    } finally { c.release(); }
  }
}
