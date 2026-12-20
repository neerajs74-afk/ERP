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
  plantFunctions: z.array(z.enum(['ROF', 'COF', 'PPL', 'PKG', 'CNF', 'TRD', 'ISD', 'HOF'])).max(8).nullable().optional(),
  description: z.string({ error: 'a definition is required (at least 3 characters)' }).trim().min(3, 'a definition is required (at least 3 characters)').max(400),
  plants: z.array(z.string().min(2).max(12)).max(200).optional(),     // plant-specific entry; [] = every plant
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
            return {
        structuredCodes: true,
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
          `SELECT t.letter, t.num, t.name, t.description, t.unit_segments, t.plant_functions, t.active,
                  coalesce((SELECT array_agg(p.code ORDER BY p.code) FROM cc_template_plant x JOIN plant p USING (plant_id)
                             WHERE x.tenant_id = t.tenant_id AND x.letter = t.letter AND x.num = t.num), '{}') AS plants
             FROM cc_template t ORDER BY t.letter, t.num`)).rows,
      };
    });
  }

  @Post('cc-catalogue/templates')
  saveTemplate(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    const t = TemplateIn.parse(body);
    return this.db.withContext(ctx, async (c) => {
      await requireAny(c, 'master.manage');
      const r = await c.query(
        `INSERT INTO cc_template (tenant_id, letter, num, name, unit_segments, plant_functions, description, active)
         VALUES (current_tenant(), $1, $2, $3, $4, $5, $6, coalesce($7, true))
         ON CONFLICT (tenant_id, letter, num) DO UPDATE
           SET name = EXCLUDED.name, unit_segments = EXCLUDED.unit_segments, plant_functions = EXCLUDED.plant_functions,
               description = EXCLUDED.description, active = EXCLUDED.active
         RETURNING letter, num, name, description, unit_segments, plant_functions, active`,
        [t.letter, t.num, t.name, t.unitSegments?.length ? t.unitSegments : null, t.plantFunctions?.length ? t.plantFunctions : null,
         t.description?.trim() || null, t.active ?? null]);
      if (t.plants) {      // plant-specific entry: only these plants (empty list = every plant)
        const found = (await c.query(`SELECT plant_id, code FROM plant WHERE code = ANY ($1::text[])`, [t.plants])).rows;
        const missing = t.plants.filter((p) => !found.some((f) => f.code === p));
        if (missing.length) throw new NotFoundException({ code: 'ERP-ORG-031', message: `plant ${missing.join(', ')} not found` });
        await c.query(`DELETE FROM cc_template_plant WHERE letter = $1 AND num = $2 AND NOT (plant_id = ANY ($3::uuid[]))`,
          [t.letter, t.num, found.map((f) => f.plant_id)]);
        await c.query(`INSERT INTO cc_template_plant (tenant_id, letter, num, plant_id)
                       SELECT current_tenant(), $1, $2, x FROM unnest($3::uuid[]) x ON CONFLICT DO NOTHING`, [t.letter, t.num, found.map((f) => f.plant_id)]);
        await c.query('SET CONSTRAINTS ALL IMMEDIATE');     // a list that strands allocations fails here (ERP-ORG-045)
      }
      return { ...r.rows[0], plants: t.plants ?? undefined };
    });
  }

  @Post('profit-centres/:code/cost-centres/generate')
  generate(@Ctx() ctx: RequestContext, @Param('code') code: string, @Body() body: unknown) {
    const b = z.object({ templates: z.array(z.string().regex(/^[A-Z][0-9]{2}$/)).max(100).optional() }).parse(body ?? {});
    return this.db.withContext(ctx, async (c) => {
      const pc = (await c.query(`SELECT pc_id FROM profit_centre WHERE code = $1`, [code])).rows[0];
      if (!pc) throw new NotFoundException({ code: 'ERP-ORG-013', message: 'profit centre not found' });
      const created = (await c.query(`SELECT generate_cost_centres($1, $2) AS n`, [pc.pc_id, b.templates ?? null])).rows[0].n;
      return { profitCentre: code, created };
    });
  }

  /** Suggested cost centres for a plant: catalogue templates for its function, segment and departments. */
  @Get('plants/:code/cost-centre-suggestions')
  suggestions(@Ctx() ctx: RequestContext, @Param('code') code: string, @Query('pc') pcCode?: string) {
    return this.db.withContext(ctx, async (c) => {
      await requireAny(c, 'report.view', 'master.manage');
      const p = (await c.query(
        `SELECT pl.code, pl.function::text AS function, pc.pc_id, pc.code AS profit_centre,
                coalesce((SELECT array_agg(letter ORDER BY letter) FROM plant_department d WHERE d.plant_id = pl.plant_id), '{}') AS departments
           FROM plant pl LEFT JOIN profit_centre pc ON pc.plant_id = pl.plant_id
                AND (CASE WHEN $2::text IS NULL THEN pc.is_primary ELSE pc.code = $2 END)
          WHERE pl.code = $1`, [code, pcCode || null])).rows[0];
      if (!p) throw new NotFoundException({ code: 'ERP-ORG-031', message: `plant ${code} not found` });
      const rows = p.pc_id ? (await c.query(
        `SELECT letter || num AS template, code, name, description, department, already FROM cc_suggestions($1)`, [p.pc_id])).rows : [];
      const pcs = (await c.query(`SELECT pc.code, pc.is_primary FROM profit_centre pc JOIN plant pl USING (plant_id)
                                   WHERE pl.code = $1 AND NOT pc.blocked ORDER BY NOT pc.is_primary, pc.code`, [code])).rows;
      return { plant: p.code, function: p.function, profitCentre: p.profit_centre, profitCentres: pcs, departments: p.departments, suggestions: rows };
    });
  }

  /** The usual departments for a plant function (to pre-fill a new plant). */
  @Get('default-departments/:fn')
  defaultDepartments(@Ctx() ctx: RequestContext, @Param('fn') fn: string, @Query('le') le?: string) {
    return this.db.withContext(ctx, async (c) => le
      ? (await c.query(`SELECT default_departments_le((SELECT le_id FROM legal_entity WHERE code = $1), $2) AS d`, [le, fn])).rows[0].d
      : (await c.query(`SELECT default_departments(current_tenant(), $1) AS d`, [fn])).rows[0].d);
  }
}
