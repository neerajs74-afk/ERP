import { Body, Controller, ForbiddenException, Get, Param, Post, Put, Query, UseGuards } from '@nestjs/common';
import { PoolClient } from 'pg';
import { z } from 'zod';
import { AuthGuard, Ctx } from './context';
import { Db, RequestContext } from './db';

const SCHEME = z.string().regex(/^[A-Z][A-Z0-9_]{1,11}$/);
const ValueIn = z.object({
  position: z.number().int().min(1).max(8),
  code: z.string().regex(/^([0-9]{2}|[A-Z]{2})$/, 'two digits or two capital letters'),
  name: z.string().min(1).max(80),
});
const DimensionIn = z.object({ name: z.string().min(2).max(60) });
const GroupIn = z.object({ code: z.string().min(2).max(16).transform((v) => v.toUpperCase()).pipe(z.string().regex(/^[0-9A-Z]+$/)), name: z.string().max(120).optional() });

async function requireAny(c: PoolClient, ...perms: string[]) {
  for (const p of perms) {
    if ((await c.query('SELECT user_can_any_le(current_app_user(), $1) AS ok', [p])).rows[0].ok) return;
  }
  throw new ForbiddenException({ code: 'ERP-AUTH-021', message: `${perms.join(' or ')} needed` });
}

/** Pair-coded code schemes (material group) and material groups. */
@Controller('materials')
@UseGuards(AuthGuard)
export class MaterialsController {
  constructor(private readonly db: Db) {}

  @Get('code-schemes/:scheme')
  scheme(@Ctx() ctx: RequestContext, @Param('scheme') scheme: string) {
    const s = SCHEME.parse(scheme);
    return this.db.withContext(ctx, async (c) => {
      await requireAny(c, 'report.view', 'master.manage');
      const dims = (await c.query(
        `SELECT position, name, char_class FROM code_dimension WHERE scheme = $1 ORDER BY position`, [s])).rows;
      const values = (await c.query(
        `SELECT position, code, name, active FROM code_value WHERE scheme = $1 ORDER BY position, code`, [s])).rows;
      return { scheme: s, dimensions: dims.map((d) => ({ ...d, values: values.filter((v) => v.position === d.position) })) };
    });
  }

  @Post('code-schemes/:scheme/dimensions')
  addDimension(@Ctx() ctx: RequestContext, @Param('scheme') scheme: string, @Body() body: unknown) {
    const s = SCHEME.parse(scheme); const d = DimensionIn.parse(body);
    return this.db.withContext(ctx, async (c) => {
      await requireAny(c, 'master.manage');
      return (await c.query(
        `INSERT INTO code_dimension (tenant_id, scheme, position, name)
         SELECT current_tenant(), $1::varchar, coalesce(max(position), 0) + 1, $2 FROM code_dimension WHERE scheme = $1::varchar
         RETURNING position, name, char_class`, [s, d.name])).rows[0];
    });
  }

  @Post('code-schemes/:scheme/values')
  addValue(@Ctx() ctx: RequestContext, @Param('scheme') scheme: string, @Body() body: unknown) {
    const s = SCHEME.parse(scheme); const v = ValueIn.parse(body);
    return this.db.withContext(ctx, async (c) => {
      await requireAny(c, 'master.manage');
      const clash = (await c.query(
        `SELECT v.position, d.name FROM code_value v JOIN code_dimension d USING (tenant_id, scheme, position)
          WHERE v.scheme = $1 AND v.code = $2`, [s, v.code])).rows[0];
      if (clash) {
        const e = new Error(`ERP-MAT-011: ${v.code} is already a ${clash.name} code (position ${clash.position}); each pair belongs to one table`);
        throw e;
      }
      return (await c.query(
        `INSERT INTO code_value (tenant_id, scheme, position, code, name) VALUES (current_tenant(), $1, $2, $3, $4)
         RETURNING position, code, name, active`, [s, v.position, v.code, v.name])).rows[0];
    });
  }

  @Put('code-schemes/:scheme/values/:code')
  setValue(@Ctx() ctx: RequestContext, @Param('scheme') scheme: string, @Param('code') code: string, @Body() body: unknown) {
    const s = SCHEME.parse(scheme);
    const b = z.object({ name: z.string().min(1).max(80).optional(), active: z.boolean().optional() }).parse(body);
    return this.db.withContext(ctx, async (c) => {
      await requireAny(c, 'master.manage');
      const r = (await c.query(
        `UPDATE code_value SET name = coalesce($3, name), active = coalesce($4, active)
          WHERE scheme = $1 AND code = $2 RETURNING position, code, name, active`, [s, code, b.name ?? null, b.active ?? null])).rows[0];
      if (!r) throw new ForbiddenException({ code: 'ERP-MAT-012', message: `no ${s} code ${code}` });
      return r;
    });
  }

  /** Explain a code pair by pair without saving anything. */
  @Get('code-schemes/:scheme/decode')
  decode(@Ctx() ctx: RequestContext, @Param('scheme') scheme: string, @Query('code') code: string) {
    const s = SCHEME.parse(scheme);
    return this.db.withContext(ctx, async (c) => {
      await requireAny(c, 'report.view', 'master.manage');
      return (await c.query(`SELECT pair_no, dimension, pair_code, pair_name FROM decode_code($1, $2)`, [s, (code ?? '').toUpperCase()])).rows;
    });
  }

  @Get('groups')
  groups(@Ctx() ctx: RequestContext) {
    return this.db.withContext(ctx, async (c) => {
      await requireAny(c, 'report.view', 'master.manage');
      return (await c.query(`SELECT code, name, blocked FROM material_group ORDER BY code`)).rows;
    });
  }

  @Post('groups')
  addGroup(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    const g = GroupIn.parse(body);
    return this.db.withContext(ctx, async (c) => {
      await requireAny(c, 'master.manage');
      return (await c.query(
        `INSERT INTO material_group (tenant_id, code, name) VALUES (current_tenant(), $1, coalesce($2, ''))
         RETURNING code, name, blocked`, [g.code, g.name?.trim() || null])).rows[0];
    });
  }
}
