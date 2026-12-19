import { Body, Controller, ForbiddenException, Get, NotFoundException, Param, Post, Query, UseGuards } from '@nestjs/common';
import { PoolClient } from 'pg';
import { z } from 'zod';
import { AuthGuard, Ctx } from './context';
import { Db, RequestContext } from './db';

const TemplateIn = z.object({
  letter: z.string().regex(/^[A-Z]$/, 'one capital letter'),
  num: z.string().regex(/^[0-9]{2}$/, 'two digits'),
  name: z.string().min(2).max(80),
  unitSegments: z.array(z.string().min(1).max(8)).max(20).nullable().optional(),
  active: z.boolean().optional(),
});

const PLANT_FUNCTIONS: Record<string, string> = {
  ROF: 'Refinery', COF: 'Crushing / oil factory', PPL: 'Processing plant', PKG: 'Packaging',
  CNF: 'Carrying & forwarding', TRD: 'Trading', ISD: 'Input service distributor',
};

async function requireAny(c: PoolClient, ...perms: string[]) {
  for (const p of perms) {
    if ((await c.query('SELECT user_can_any_le(current_app_user(), $1) AS ok', [p])).rows[0].ok) return;
  }
  throw new ForbiddenException({ code: 'ERP-AUTH-021', message: `${perms.join(' or ')} needed` });
}

/** Organisation structure: LEs, business places, plants, segments, profit centres, cost centre catalogue. */
@Controller('org')
@UseGuards(AuthGuard)
export class OrgController {
  constructor(private readonly db: Db) {}

  @Get('structure')
  structure(@Ctx() ctx: RequestContext) {
    return this.db.withContext(ctx, async (c) => {
      await requireAny(c, 'report.view', 'master.manage');
      const q = async (sql: string) => (await c.query(sql)).rows;
      const [tenant] = await q(`SELECT code, name, structured_codes FROM tenant WHERE tenant_id = current_tenant()`);
      return {
        structuredCodes: tenant?.structured_codes ?? false,
        plantFunctions: PLANT_FUNCTIONS,
        legalEntities: await q(`SELECT code, short_code, name FROM legal_entity ORDER BY code`),
        businessPlaces: await q(
          `SELECT b.code, e.code AS le, b.gstin, b.state_code, b.name, b.sap_code, b.tds_section
             FROM business_place b JOIN legal_entity e ON e.le_id = b.le_id ORDER BY e.code, b.code`),
        plants: await q(
          `SELECT p.code, p.name, e.code AS le, b.code AS business_place, p.function::text AS function
             FROM plant p JOIN legal_entity e ON e.le_id = p.le_id JOIN business_place b ON b.bplace_id = p.bplace_id
            ORDER BY p.code`),
        segments: await q(`SELECT code, name, kind::text AS kind FROM segment ORDER BY kind, code`),
        profitCentres: await q(
          `SELECT pc.code, pc.name, pc.blocked, u.code AS unit_segment, ps.code AS product_segment, pl.code AS plant,
                  coalesce((SELECT array_agg(e.code ORDER BY e.code) FROM profit_centre_le x JOIN legal_entity e ON e.le_id = x.le_id
                             WHERE x.pc_id = pc.pc_id), '{}') AS legal_entities,
                  (SELECT count(*)::int FROM cost_centre cc WHERE cc.pc_id = pc.pc_id) AS cost_centres
             FROM profit_centre pc JOIN segment u ON u.segment_id = pc.segment_id
             LEFT JOIN segment ps ON ps.segment_id = pc.product_segment_id
             LEFT JOIN plant pl ON pl.plant_id = pc.plant_id
            ORDER BY pc.code`),
      };
    });
  }

  @Get('cost-centres')
  costCentres(@Ctx() ctx: RequestContext, @Query('pc') pc?: string) {
    return this.db.withContext(ctx, async (c) => {
      await requireAny(c, 'report.view', 'master.manage');
      return (await c.query(
        `SELECT cc.code, cc.name, cc.blocked, cc.dept_letter, d.name AS department, pc.code AS profit_centre, e.code AS le
           FROM cost_centre cc JOIN profit_centre pc ON pc.pc_id = cc.pc_id JOIN legal_entity e ON e.le_id = cc.le_id
           LEFT JOIN cc_department d ON d.tenant_id = cc.tenant_id AND d.letter = cc.dept_letter
          WHERE ($1::text IS NULL OR pc.code = $1) ORDER BY cc.code`, [pc ?? null])).rows;
    });
  }

  @Get('cc-catalogue')
  catalogue(@Ctx() ctx: RequestContext) {
    return this.db.withContext(ctx, async (c) => {
      await requireAny(c, 'report.view', 'master.manage');
      return {
        departments: (await c.query(`SELECT letter, name FROM cc_department ORDER BY letter`)).rows,
        templates: (await c.query(
          `SELECT letter, num, name, unit_segments, active FROM cc_template ORDER BY letter, num`)).rows,
      };
    });
  }

  @Post('cc-catalogue/templates')
  saveTemplate(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    const t = TemplateIn.parse(body);
    return this.db.withContext(ctx, async (c) => {
      await requireAny(c, 'master.manage');
      const r = await c.query(
        `INSERT INTO cc_template (tenant_id, letter, num, name, unit_segments, active)
         VALUES (current_tenant(), $1, $2, $3, $4, coalesce($5, true))
         ON CONFLICT (tenant_id, letter, num) DO UPDATE
           SET name = EXCLUDED.name, unit_segments = EXCLUDED.unit_segments, active = EXCLUDED.active
         RETURNING letter, num, name, unit_segments, active`,
        [t.letter, t.num, t.name, t.unitSegments ?? null, t.active ?? null]);
      return r.rows[0];
    });
  }

  @Post('profit-centres/:code/cost-centres/generate')
  generate(@Ctx() ctx: RequestContext, @Param('code') code: string) {
    return this.db.withContext(ctx, async (c) => {
      const pc = (await c.query(`SELECT pc_id FROM profit_centre WHERE code = $1`, [code])).rows[0];
      if (!pc) throw new NotFoundException({ code: 'ERP-ORG-013', message: 'profit centre not found' });
      const created = (await c.query(`SELECT generate_cost_centres($1) AS n`, [pc.pc_id])).rows[0].n;
      return { profitCentre: code, created };
    });
  }
}
