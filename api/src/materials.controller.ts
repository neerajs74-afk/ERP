import { Body, Controller, ForbiddenException, Get, NotFoundException, Param, Post, Put, Query, UseGuards } from '@nestjs/common';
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
const MaterialIn = z.object({
  code: z.string().regex(/^[0-9]{10}$/).optional(),
  materialType: z.string().regex(/^[A-Z][A-Z0-9]{3}$/),
  materialGroup: z.string().min(2).max(16).transform((v) => v.toUpperCase()),
  description: z.string().min(2).max(120),
  baseUom: z.string().min(1).max(3),
  hsnCode: z.string().regex(/^([0-9]{4}|[0-9]{6}|[0-9]{8})$/, '4, 6 or 8 digits').optional(),
  netWeight: z.number().nonnegative().optional(),
  grossWeight: z.number().nonnegative().optional(),
  weightUom: z.string().max(3).optional(),
  batchManaged: z.boolean().optional(),
  shelfLifeDays: z.number().int().positive().optional(),
});
const MaterialChange = MaterialIn.omit({ code: true, materialType: true }).partial().extend({ blocked: z.boolean().optional() });
const UomIn = z.object({ altUom: z.string().min(1).max(3), numerator: z.number().positive(), denominator: z.number().positive().default(1) });
const PlantIn = z.object({
  plant: z.string().min(1),
  standardPrice: z.number().nonnegative().optional(),
  priceUnit: z.union([z.literal(1), z.literal(10), z.literal(100), z.literal(1000)]).optional(),
  purchasingGroup: z.string().max(3).optional(),
  mrpType: z.enum(['ND', 'PD', 'VB']).optional(),
  reorderPoint: z.number().nonnegative().optional(),
  procurement: z.enum(['F', 'E', 'X']).optional(),
  defaultSloc: z.string().max(8).optional(),
  blocked: z.boolean().optional(),
});
const TypeChange = z.object({
  name: z.string().min(2).max(60).optional(),
  rangeTo: z.number().int().optional(),
  canBuy: z.boolean().optional(), canMake: z.boolean().optional(), canSell: z.boolean().optional(),
});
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

  // ---------------------------------------------------------------- units and material types
  @Get('uoms')
  uoms(@Ctx() ctx: RequestContext) {
    return this.db.withContext(ctx, async (c) =>
      (await c.query(`SELECT code, name, dimension::text AS dimension, to_base, uqc, is_packaging FROM uom ORDER BY dimension, to_base, code`)).rows);
  }

  @Get('types')
  types(@Ctx() ctx: RequestContext) {
    return this.db.withContext(ctx, async (c) => {
      await requireAny(c, 'report.view', 'master.manage');
      return (await c.query(
        `SELECT t.code, t.name, t.range_from::text, t.range_to::text, t.next_number::text, t.price_control::text AS price_control,
                t.valuation_class, t.valuated, t.can_buy, t.can_make, t.can_sell,
                (SELECT count(*)::int FROM material m WHERE m.tenant_id = t.tenant_id AND m.material_type = t.code) AS materials
           FROM material_type t ORDER BY t.range_from`)).rows;
    });
  }

  @Put('types/:code')
  changeType(@Ctx() ctx: RequestContext, @Param('code') code: string, @Body() body: unknown) {
    const b = TypeChange.parse(body);
    return this.db.withContext(ctx, async (c) => {
      await requireAny(c, 'master.manage');
      const r = (await c.query(
        `UPDATE material_type SET name = coalesce($2, name), range_to = coalesce($3, range_to),
                can_buy = coalesce($4, can_buy), can_make = coalesce($5, can_make), can_sell = coalesce($6, can_sell)
          WHERE code = $1 RETURNING code, name, range_to::text, can_buy, can_make, can_sell`,
        [code, b.name ?? null, b.rangeTo ?? null, b.canBuy ?? null, b.canMake ?? null, b.canSell ?? null])).rows[0];
      if (!r) throw new ForbiddenException({ code: 'ERP-MAT-024', message: `no material type ${code}` });
      return r;
    });
  }

  // ---------------------------------------------------------------- materials
  @Get('materials')
  materials(@Ctx() ctx: RequestContext, @Query('q') q?: string, @Query('type') type?: string) {
    return this.db.withContext(ctx, async (c) => {
      await requireAny(c, 'report.view', 'master.manage');
      return (await c.query(
        `SELECT m.code, m.material_type, m.description, m.base_uom, m.hsn_code, g.code AS material_group, m.blocked,
                coalesce((SELECT array_agg(p.code ORDER BY p.code) FROM material_plant mp JOIN plant p ON p.plant_id = mp.plant_id
                           WHERE mp.material_id = m.material_id), '{}') AS plants
           FROM material m JOIN material_group g ON g.mg_id = m.mg_id
          WHERE ($1::text IS NULL OR m.code LIKE $1 || '%' OR m.description ILIKE '%' || $1 || '%' OR g.code LIKE upper($1) || '%')
            AND ($2::text IS NULL OR m.material_type = $2)
          ORDER BY m.code LIMIT 500`, [q?.trim() || null, type || null])).rows;
    });
  }

  @Get('materials/:code')
  material(@Ctx() ctx: RequestContext, @Param('code') code: string) {
    return this.db.withContext(ctx, async (c) => {
      await requireAny(c, 'report.view', 'master.manage');
      const m = (await c.query(
        `SELECT m.material_id, m.code, m.material_type, t.name AS type_name, t.price_control::text AS type_price_control, t.valuated,
                m.description, m.base_uom, m.hsn_code, m.net_weight, m.gross_weight, m.weight_uom, m.batch_managed,
                m.shelf_life_days, m.blocked, g.code AS material_group, g.name AS material_group_name
           FROM material m JOIN material_type t ON t.tenant_id = m.tenant_id AND t.code = m.material_type
           JOIN material_group g ON g.mg_id = m.mg_id WHERE m.code = $1`, [code])).rows[0];
      if (!m) throw new NotFoundException({ code: 'ERP-MAT-038', message: `material ${code} not found` });
      const uoms = (await c.query(
        `SELECT alt_uom, numerator, denominator FROM material_uom WHERE material_id = $1 ORDER BY alt_uom`, [m.material_id])).rows;
      const plants = (await c.query(
        `SELECT p.code AS plant, p.name AS plant_name, mp.price_control::text AS price_control, mp.standard_price, mp.moving_avg_price,
                mp.price_unit, mp.purchasing_group, mp.mrp_type, mp.reorder_point, mp.procurement, mp.default_sloc, mp.blocked,
                (mp.price_control = 'S' AND $2 AND coalesce(mp.standard_price, 0) = 0) AS needs_standard_price
           FROM material_plant mp JOIN plant p ON p.plant_id = mp.plant_id WHERE mp.material_id = $1 ORDER BY p.code`,
        [m.material_id, m.valuated])).rows;
      const { material_id, ...rest } = m;
      return { ...rest, uoms, plants };
    });
  }

  @Post('materials')
  createMaterial(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    const m = MaterialIn.parse(body);
    return this.db.withContext(ctx, async (c) => {
      await requireAny(c, 'master.manage');
      const mg = (await c.query(`SELECT mg_id FROM material_group WHERE code = $1`, [m.materialGroup])).rows[0];
      if (!mg) throw new NotFoundException({ code: 'ERP-MAT-039', message: `material group ${m.materialGroup} not found` });
      return (await c.query(
        `INSERT INTO material (tenant_id, code, material_type, mg_id, description, base_uom, hsn_code, net_weight, gross_weight,
                               weight_uom, batch_managed, shelf_life_days, created_by)
         VALUES (current_tenant(), coalesce($1, ''), $2, $3, $4, upper($5), $6, $7, $8, upper($9), coalesce($10, false), $11, current_app_user())
         RETURNING code, material_type, description`,
        [m.code ?? null, m.materialType, mg.mg_id, m.description.trim(), m.baseUom, m.hsnCode ?? null, m.netWeight ?? null,
         m.grossWeight ?? null, m.weightUom ?? null, m.batchManaged ?? null, m.shelfLifeDays ?? null])).rows[0];
    });
  }

  @Put('materials/:code')
  changeMaterial(@Ctx() ctx: RequestContext, @Param('code') code: string, @Body() body: unknown) {
    const m = MaterialChange.parse(body);
    return this.db.withContext(ctx, async (c) => {
      await requireAny(c, 'master.manage');
      const mg = m.materialGroup ? (await c.query(`SELECT mg_id FROM material_group WHERE code = $1`, [m.materialGroup])).rows[0] : null;
      if (m.materialGroup && !mg) throw new NotFoundException({ code: 'ERP-MAT-039', message: `material group ${m.materialGroup} not found` });
      const r = (await c.query(
        `UPDATE material SET mg_id = coalesce($2, mg_id), description = coalesce($3, description), base_uom = coalesce(upper($4), base_uom),
                hsn_code = coalesce($5, hsn_code), net_weight = coalesce($6, net_weight), gross_weight = coalesce($7, gross_weight),
                weight_uom = coalesce(upper($8), weight_uom), batch_managed = coalesce($9, batch_managed),
                shelf_life_days = coalesce($10, shelf_life_days), blocked = coalesce($11, blocked)
          WHERE code = $1 RETURNING code, description, blocked`,
        [code, mg?.mg_id ?? null, m.description ?? null, m.baseUom ?? null, m.hsnCode ?? null, m.netWeight ?? null,
         m.grossWeight ?? null, m.weightUom ?? null, m.batchManaged ?? null, m.shelfLifeDays ?? null, m.blocked ?? null])).rows[0];
      if (!r) throw new NotFoundException({ code: 'ERP-MAT-038', message: `material ${code} not found` });
      return r;
    });
  }

  @Post('materials/:code/uoms')
  addUom(@Ctx() ctx: RequestContext, @Param('code') code: string, @Body() body: unknown) {
    const u = UomIn.parse(body);
    return this.db.withContext(ctx, async (c) => {
      await requireAny(c, 'master.manage');
      return (await c.query(
        `INSERT INTO material_uom (tenant_id, material_id, alt_uom, numerator, denominator)
         SELECT current_tenant(), material_id, upper($2), $3, $4 FROM material WHERE code = $1
         ON CONFLICT (tenant_id, material_id, alt_uom) DO UPDATE SET numerator = EXCLUDED.numerator, denominator = EXCLUDED.denominator
         RETURNING alt_uom, numerator, denominator`, [code, u.altUom, u.numerator, u.denominator])).rows[0]
        ?? (() => { throw new NotFoundException({ code: 'ERP-MAT-038', message: `material ${code} not found` }); })();
    });
  }

  @Post('materials/:code/plants')
  extend(@Ctx() ctx: RequestContext, @Param('code') code: string, @Body() body: unknown) {
    const p = PlantIn.parse(body);
    return this.db.withContext(ctx, async (c) => {
      await requireAny(c, 'master.manage');
      const ids = (await c.query(
        `SELECT (SELECT material_id FROM material WHERE code = $1) AS m, (SELECT plant_id FROM plant WHERE code = $2) AS p`, [code, p.plant])).rows[0];
      if (!ids.m || !ids.p) throw new NotFoundException({ code: 'ERP-MAT-056', message: `material ${code} or plant ${p.plant} not found` });
      const args = [ids.m, ids.p, p.standardPrice ?? null, p.priceUnit ?? null, p.purchasingGroup ?? null, p.mrpType ?? null,
                    p.reorderPoint ?? null, p.procurement ?? null, p.defaultSloc ?? null, p.blocked ?? null];
      const ret = `RETURNING price_control::text AS price_control, standard_price, procurement, mrp_type`;
      const upd = (await c.query(
        `UPDATE material_plant SET standard_price = coalesce($3, standard_price), price_unit = coalesce($4, price_unit),
                purchasing_group = coalesce($5, purchasing_group), mrp_type = coalesce($6, mrp_type),
                reorder_point = coalesce($7, reorder_point), procurement = coalesce($8, procurement),
                default_sloc = coalesce($9, default_sloc), blocked = coalesce($10, blocked)
          WHERE material_id = $1 AND plant_id = $2 ${ret}`, args)).rows[0];
      if (upd) return upd;
      return (await c.query(
        `INSERT INTO material_plant (tenant_id, material_id, plant_id, price_control, standard_price, price_unit, purchasing_group,
                                     mrp_type, reorder_point, procurement, default_sloc, blocked)
         VALUES (current_tenant(), $1, $2, 'V', $3, coalesce($4, 1), $5, coalesce($6, 'ND'), $7, coalesce($8, 'F'), $9, coalesce($10, false)) ${ret}`,
        args)).rows[0];
    });
  }
}
