import { Body, Controller, ForbiddenException, Get, Param, ParseUUIDPipe, Post, Put, Query, UseGuards } from '@nestjs/common';
import { PoolClient } from 'pg';
import { z } from 'zod';
import { AuthGuard, Ctx } from './context';
import { Db, RequestContext } from './db';

const SeriesIn = z.object({
  businessPlaceCode: z.string().min(1),
  fiscalYear: z.number().int().min(2000).max(2100),
  docKind: z.string().min(2).max(4),
  prefix: z.string().max(16).regex(/^[A-Za-z0-9/-]*$/, 'letters, digits, / and - only'),
  seqWidth: z.number().int().min(1).max(16),
});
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

  /* ---------------------------------------------------------------- GST document series (per GSTIN) */
  @Get('gst-series')
  gstSeries(@Ctx() ctx: RequestContext, @Query('fy') fy?: string) {
    return this.db.withContext(ctx, async (c) => {
      const series = (await c.query(
        `SELECT s.series_id, e.code AS le_code, b.code AS business_place_code, b.gstin, s.fiscal_year, s.doc_kind, k.name AS doc_kind_name,
                s.prefix, s.seq_width, s.next_value, s.active, p.first_number, p.last_number, p.length, p.capacity
           FROM gst_series s JOIN business_place b ON b.bplace_id = s.bplace_id JOIN legal_entity e ON e.le_id = s.le_id
           JOIN gst_doc_kind k ON k.code = s.doc_kind, LATERAL gst_series_preview(s.prefix, s.seq_width, s.next_value) p
          WHERE ($1::int IS NULL OR s.fiscal_year = $1) ORDER BY b.code, s.fiscal_year, s.doc_kind, s.prefix`, [fy ? Number(fy) : null])).rows;
      const places = (await c.query(
        `SELECT b.code, b.gstin, b.name, e.code AS le_code FROM business_place b JOIN legal_entity e ON e.le_id = b.le_id ORDER BY b.code`)).rows;
      const kinds = (await c.query('SELECT code, name FROM gst_doc_kind ORDER BY code')).rows;
      return { series, places, kinds };
    });
  }

  /** Check a proposed series without saving it: length, characters and collisions within the GSTIN and year. */
  @Post('gst-series/check')
  async checkSeries(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    const b = SeriesIn.parse(body);
    try {
      await this.db.withContext(ctx, async (c) => {
        await this.insertSeries(c, b);
        throw new Error('__ROLLBACK_OK__');
      });
    } catch (e: any) {
      if (e.message !== '__ROLLBACK_OK__') throw e;
    }
    return this.db.withContext(ctx, async (c) =>
      ({ ok: true, ...(await c.query('SELECT * FROM gst_series_preview($1, $2)', [b.prefix, b.seqWidth])).rows[0] }));
  }

  @Post('gst-series')
  createSeries(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    const b = SeriesIn.parse(body);
    return this.db.withContext(ctx, (c) => this.insertSeries(c, b));
  }

  @Put('gst-series/:id')
  setSeriesActive(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: any) {
    return this.db.withContext(ctx, async (c) => {
      await requireAny(c, 'master.manage');
      const r = await c.query('UPDATE gst_series SET active = $2 WHERE series_id = $1 RETURNING series_id, active', [id, !!body?.active]);
      if (!r.rowCount) throw new ForbiddenException({ code: 'ERP-REQ-404', message: 'Series not found' });
      return r.rows[0];
    });
  }

  private async insertSeries(c: PoolClient, b: z.infer<typeof SeriesIn>) {
    await requireAny(c, 'master.manage');
    const bp = (await c.query('SELECT bplace_id, le_id FROM business_place WHERE code = $1', [b.businessPlaceCode])).rows[0];
    if (!bp) throw new Error(`ERP-REQ-002: business place ${b.businessPlaceCode} not found`);
    if (b.prefix.length + b.seqWidth > 16) {
      throw new Error(`ERP-NUM-002: ${b.prefix.length + b.seqWidth} characters; GST document numbers allow 16 (Rule 46(b))`);
    }
    const r = await c.query(
      `INSERT INTO gst_series (tenant_id, le_id, bplace_id, fiscal_year, doc_kind, prefix, seq_width, created_by)
       VALUES (current_tenant(), $1, $2, $3, $4, $5, $6, current_app_user()) RETURNING series_id`,
      [bp.le_id, bp.bplace_id, b.fiscalYear, b.docKind.toUpperCase(), b.prefix, b.seqWidth]);
    return { seriesId: r.rows[0].series_id, ...b };
  }
}
