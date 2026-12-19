import { Body, Controller, ForbiddenException, Get, Param, ParseUUIDPipe, Put, UseGuards } from '@nestjs/common';
import { PoolClient } from 'pg';
import { z } from 'zod';
import { AuthGuard, Ctx } from './context';
import { Db, RequestContext } from './db';

const RolesIn = z.object({ le: z.string().min(1), roles: z.array(z.string().regex(/^[a-z][a-z0-9_]{1,39}$/)).max(10) });
const ApprovalIn = z.object({
  mode: z.enum(['direct', 'maker_checker', 'tiered']),
  thresholdInr: z.union([z.string(), z.number()]).transform(String).refine((v) => /^\d{1,17}(\.\d{1,2})?$/.test(v), 'amount').optional(),
});

async function requireAny(c: PoolClient, perm: string) {
  const ok = (await c.query('SELECT user_can_any_le(current_app_user(), $1) AS ok', [perm])).rows[0].ok;
  if (!ok) throw new ForbiddenException({ code: 'ERP-AUTH-021', message: `${perm} needed` });
}

/** Roles, permissions, segregation-of-duties rules and per-LE approval settings. */
@Controller('admin')
@UseGuards(AuthGuard)
export class AdminController {
  constructor(private readonly db: Db) {}

  @Get('roles')
  roles(@Ctx() ctx: RequestContext) {
    return this.db.withContext(ctx, async (c) => {
      await requireAny(c, 'user.manage');
      const roles = (await c.query(
        `SELECT r.code, r.name, r.is_system, coalesce(array_agg(rp.perm ORDER BY rp.perm) FILTER (WHERE rp.perm IS NOT NULL), '{}') AS permissions
           FROM role r LEFT JOIN role_permission rp ON rp.tenant_id = r.tenant_id AND rp.role_code = r.code
          GROUP BY r.code, r.name, r.is_system ORDER BY r.name`)).rows;
      const permissions = (await c.query('SELECT code, description, sensitive FROM permission ORDER BY code')).rows;
      const sod = (await c.query('SELECT perm_a, perm_b, level, reason FROM sod_rule ORDER BY level, perm_a')).rows;
      return { roles, permissions, sodRules: sod };
    });
  }

  /** Replace a user's roles in one LE. Conflicting authorities are refused by the database (ERP-SOD-001). */
  @Put('users/:id/roles')
  setRoles(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const b = RolesIn.parse(body);
    return this.db.withContext(ctx, async (c) => {
      await requireAny(c, 'user.manage');
      if (id === ctx.userId) throw new ForbiddenException({ code: 'ERP-SOD-002', message: 'You cannot change your own roles' });
      const le = (await c.query('SELECT le_id FROM legal_entity WHERE code = $1', [b.le])).rows[0];
      if (!le) throw new ForbiddenException({ code: 'ERP-REQ-002', message: `Legal entity ${b.le} not found` });
      await c.query('SET CONSTRAINTS ALL DEFERRED');   // check the final set of roles, not each step
      await c.query('DELETE FROM user_le_role WHERE user_id = $1 AND le_id = $2', [id, le.le_id]);
      for (const r of b.roles) {
        await c.query('INSERT INTO user_le_role (tenant_id, user_id, le_id, role) VALUES (current_tenant(), $1, $2, $3)', [id, le.le_id, r]);
      }
      await c.query('SET CONSTRAINTS ALL IMMEDIATE');
      const warnings = (await c.query('SELECT perm_a, perm_b, reason FROM sod_conflicts($1, $2) WHERE level = $3', [id, le.le_id, 'warn'])).rows;
      return { user: id, le: b.le, roles: b.roles, warnings };
    });
  }

  /** Approval flow of an LE: direct, maker_checker or tiered (with the limit for tiered). */
  @Put('legal-entities/:le/approval')
  setApproval(@Ctx() ctx: RequestContext, @Param('le') leCode: string, @Body() body: unknown) {
    const b = ApprovalIn.parse(body);
    return this.db.withContext(ctx, async (c) => {
      await requireAny(c, 'master.manage');
      const r = await c.query(
        `UPDATE legal_entity SET approval_mode = $2, jv_threshold_inr = coalesce($3::numeric, jv_threshold_inr)
          WHERE code = $1 RETURNING code, approval_mode, jv_threshold_inr`, [leCode, b.mode, b.thresholdInr ?? null]);
      if (!r.rowCount) throw new ForbiddenException({ code: 'ERP-REQ-002', message: `Legal entity ${leCode} not found` });
      return r.rows[0];
    });
  }
}
