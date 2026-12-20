import { Body, Controller, Delete, ForbiddenException, Get, NotFoundException, Param, Post, Put, Query, UnprocessableEntityException, UseGuards } from '@nestjs/common';
import { PoolClient } from 'pg';
import { z } from 'zod';
import { AuthGuard, Ctx } from './context';
import { Db, RequestContext } from './db';

/* Maintenance of the organisation masters: group, legal entities, GSTINs (business places), plants,
   segments, product groups, profit centres and cost centres. Add, change, activate / deactivate, delete.
   The database enforces the rules (codes, one profit centre per plant, states, formats); this layer maps
   requests to rows and turns "in use" into a clear message. */

const opt = (s: z.ZodString) => s.optional().nullable().transform((v) => (v === '' || v == null ? null : v));
const AddressIn = z.object({
  line1: z.string().min(3).max(120),
  line2: opt(z.string().max(120)),
  ward: opt(z.string().max(60)),
  taluka: opt(z.string().max(60)),
  district: opt(z.string().max(60)),
  city: opt(z.string().max(60)),
  stateCode: opt(z.string().regex(/^[0-9]{2}$/)),
  region: opt(z.string().max(60)),
  country: z.string().regex(/^[A-Z]{2}$/).default('IN'),
  pin: z.string().min(3).max(10),
});
type Address = z.infer<typeof AddressIn>;
const Contact = {
  contactName: opt(z.string().max(80)),
  contactEmail: opt(z.string().email()),
  contactPhone: opt(z.string().regex(/^\+?[0-9 ()-]{7,20}$/, 'phone number')),
};
const GroupIn = z.object({
  name: z.string().min(2).max(120), description: opt(z.string().max(300)), website: opt(z.string().max(120)),
  address: AddressIn.nullable().optional(), ...Contact,
});
const LeIn = z.object({
  code: z.string().regex(/^[A-Z0-9]{2,8}$/, '2-8 capital letters or digits'),
  shortCode: z.string().regex(/^[A-Z0-9]{2}$/, '2 capital letters or digits'),
  name: z.string().min(2).max(120),
  pan: z.string().regex(/^[A-Z]{5}[0-9]{4}[A-Z]$/, 'PAN format AAAAA9999A'),
  entityType: z.enum(['company', 'llp', 'partnership', 'proprietorship', 'trust', 'society', 'other']).default('company'),
  registrationNo: opt(z.string().max(40)),
  tan: opt(z.string().regex(/^[A-Z]{4}[0-9]{5}[A-Z]$/, 'TAN format AAAA99999A')),
  incorporationDate: opt(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)),
  regAddress: AddressIn.nullable().optional(),
  corpAddress: AddressIn.nullable().optional(),           // null = same as registered
  contactDesignation: opt(z.string().max(60)),
  website: opt(z.string().max(120)),
  jvThresholdInr: z.number().nonnegative().optional(),
  cutoverDate: opt(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)),
  independentRollout: z.boolean().optional(),
  ...Contact,
});
const BplaceIn = z.object({
  code: z.string().regex(/^[A-Z0-9-]{2,12}$/), le: z.string(), gstin: z.string().regex(/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/, 'GSTIN format'),
  name: z.string().min(2).max(80), sapCode: opt(z.string().regex(/^[A-Z0-9]{4}$/)), tdsSection: opt(z.string().regex(/^[A-Z0-9]{1,4}$/)),
  address: AddressIn.nullable().optional(),
});
const PlantIn = z.object({
  number: z.string().regex(/^[0-9]{2}$/, 'two digits'),                 // the LE short code is added to make the plant code
  le: z.string(), businessPlace: z.string(),
  name: z.string().min(2).max(80), function: z.enum(['ROF', 'COF', 'PPL', 'PKG', 'CNF', 'TRD', 'ISD', 'HOF'], { message: 'choose the plant function' }),
  address: AddressIn.nullable().optional(), contactName: Contact.contactName, contactPhone: Contact.contactPhone,
  departments: z.array(z.string().regex(/^[A-Z]$/)).max(26).optional(),  // departments the plant has
  segment: z.string().regex(/^[A-Z]$/).optional().nullable(),             // profit centre the plant adopts
  productGroup: z.string().regex(/^[A-Z]$/).optional().nullable(),
  pcDescription: z.string().trim().max(300).optional().nullable(),        // definition of the profit centre it adopts
});
const SegmentIn = z.object({
  code: z.string().regex(/^[A-Z]$/, 'one capital letter'), name: z.string().min(2).max(60), description: z.string({ error: 'a definition is required (at least 3 characters)' }).trim().min(3, 'a definition is required (at least 3 characters)').max(300),
});
const Validity = {
  validFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), validTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
  renew: z.enum(['none', 'monthly', 'quarterly', 'yearly']).optional(),
};
const PcIn = z.object({
  plant: z.string(), segment: z.string().regex(/^[A-Z]$/), productGroup: z.string().regex(/^[A-Z]$/),
  name: z.string().min(2).max(80), description: z.string({ error: 'a definition is required (at least 3 characters)' }).trim().min(3, 'a definition is required (at least 3 characters)').max(300), ...Validity,
});
const CcIn = z.object({
  profitCentre: z.string(),
  entries: z.array(z.string().regex(/^[A-Z][0-9]{2}$/, 'catalogue entry: letter + two digits')).min(1).max(100).optional(),
  department: z.string().regex(/^[A-Z]$/).optional(), num: z.string().regex(/^[0-9]{2}$/).optional(),   // one entry, older form
}).refine((x) => x.entries || (x.department && x.num), { message: 'choose the catalogue entries to allocate' });
const ActiveIn = z.object({ active: z.boolean(), withChildren: z.boolean().optional() });   // withChildren: confirm the roll-down
const DeptIn = z.object({ letter: z.string().regex(/^[A-Z]$/, 'one capital letter'), name: z.string().min(2).max(60), description: z.string({ error: 'a definition is required (at least 3 characters)' }).trim().min(3, 'a definition is required (at least 3 characters)').max(400) });
const ValidityIn = z.object(Validity);

async function requireMaster(c: PoolClient) {
  if (!(await c.query(`SELECT user_can_any_le(current_app_user(), 'master.manage') AS ok`)).rows[0].ok) {
    throw new ForbiddenException({ code: 'ERP-AUTH-021', message: 'master.manage needed' });
  }
}

/** Insert or update an address; returns its id (null clears). */
async function saveAddress(c: PoolClient, id: string | null, a: Address | null | undefined): Promise<string | null | undefined> {
  if (a === undefined) return undefined;                  // not sent: keep as is
  if (a === null) return null;
  const v = [a.line1, a.line2, a.ward, a.taluka, a.district, a.city, a.country === 'IN' ? a.stateCode : null,
             a.country === 'IN' ? null : a.region, a.country, a.pin.toUpperCase()];
  if (id) {
    await c.query(`UPDATE address SET line1=$2, line2=$3, ward=$4, taluka=$5, district=$6, city=$7, state_code=$8, region=$9, country=$10, pin=$11
                    WHERE address_id = $1`, [id, ...v]);
    return id;
  }
  return (await c.query(
    `INSERT INTO address (tenant_id, line1, line2, ward, taluka, district, city, state_code, region, country, pin)
     VALUES (current_tenant(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING address_id`, v)).rows[0].address_id;
}

/** Delete, turning a foreign-key refusal into "in use; deactivate instead". */
/**
 * Deletion of master data is a request: the ERP MDM Manager raises it with a reason, the ERP Controller approves it
 * (decision 20 Dec 2026). Child entries must be rolled back first; the request is refused while they exist.
 */
const DeleteIn = z.object({ reason: z.string().trim().min(5, 'give a reason (at least 5 characters)') });
async function requestDelete(c: PoolClient, recordType: string, code: string, body: unknown) {
  const { reason } = DeleteIn.parse(body ?? {});
  const b = (await c.query(`SELECT kind, n, codes FROM org_impact($1, $2, 'delete') WHERE effect = 'blocks'`, [recordType, code])).rows;
  if (b.length) {
    throw new UnprocessableEntityException({ code: 'ERP-ORG-030',
      message: `${code} cannot be deleted while it has ${b.map((x: any) => `${x.n} ${x.kind}${x.codes ? ` (${x.codes})` : ''}`).join('; ')}. Roll those back first, or deactivate it instead`,
      blockers: b });
  }
  const r = (await c.query(`SELECT * FROM request_md_change($1, $2, 'delete', $3)`, [recordType, code, reason])).rows[0];
  return { requested: true, request: { id: r.request_id, no: Number(r.request_no), recordType, code, status: r.status } };
}

const addrSql = (alias: string) => `CASE WHEN ${alias}.address_id IS NULL THEN NULL ELSE jsonb_build_object(
  'line1', ${alias}.line1, 'line2', ${alias}.line2, 'ward', ${alias}.ward, 'taluka', ${alias}.taluka, 'district', ${alias}.district,
  'city', ${alias}.city, 'stateCode', ${alias}.state_code, 'region', ${alias}.region, 'country', ${alias}.country, 'pin', ${alias}.pin) END`;

@Controller('org')
@UseGuards(AuthGuard)
export class OrgAdminController {
  constructor(private readonly db: Db) {}

  @Get('states')
  states(@Ctx() ctx: RequestContext) {
    return this.db.withContext(ctx, async (c) => (await c.query(`SELECT code, name, abbr FROM state ORDER BY name`)).rows);
  }

  /** Gaps in the organisation masters and cost centre coverage per profit centre (status report). */
  @Get('gaps')
  gaps(@Ctx() ctx: RequestContext) {
    return this.db.withContext(ctx, async (c) => ({
      coverage: (await c.query(`SELECT profit_centre, name, plant, le, active, cc_active, cc_inactive, departments_covered, departments_open,
                                       departments_gap, departments_info, status, is_primary
                                  FROM v_pc_coverage ORDER BY profit_centre`)).rows,
      gaps: (await c.query(`SELECT severity, object, code, issue, fix, level FROM v_org_gaps ORDER BY sort, code`)).rows,
      plantDepartments: (await c.query(`SELECT plant, letter, department, department_active, plant_active, ticked, cc_active, primary_pc
                                          FROM v_plant_department ORDER BY plant, letter`)).rows,
      departments: (await c.query(`SELECT profit_centre, plant, letter, department, department_active, pc_active, is_primary, ticked, cc_active, cc_inactive, plant_cc_active
                                     FROM v_pc_department ORDER BY profit_centre, letter`)).rows,
      usage: (await c.query(`SELECT letter, name, active, legal_entities, plants, cost_centres, unused_by
                               FROM v_department_usage ORDER BY sort_order, letter`)).rows,
      asOf: new Date().toISOString(),
    }));
  }

  /** Full details of every organisation object, for the maintenance screen. */
  @Get('details')
  details(@Ctx() ctx: RequestContext) {
    return this.db.withContext(ctx, async (c) => {
      const q = async (sql: string) => (await c.query(sql)).rows;
      const [group] = await q(`SELECT t.code, t.name, t.group_currency, t.description, t.website, t.contact_name, t.contact_email, t.contact_phone,
                                      ${addrSql('a')} AS address
                                 FROM tenant t LEFT JOIN address a ON a.address_id = t.address_id WHERE t.tenant_id = current_tenant()`);
      return {
        group,
        legalEntities: await q(`SELECT e.code, e.short_code, e.name, e.pan, e.entity_type::text AS entity_type, e.registration_no, e.tan,
                                       e.incorporation_date, e.contact_name, e.contact_designation, e.contact_email, e.contact_phone, e.website,
                                       e.jv_threshold_inr, e.cutover_date, e.independent_rollout, e.active,
                                       ${addrSql('r')} AS reg_address, ${addrSql('k')} AS corp_address,
                                       (SELECT count(*)::int FROM journal_header j WHERE j.le_id = e.le_id) AS journals
                                  FROM legal_entity e LEFT JOIN address r ON r.address_id = e.reg_address_id
                                  LEFT JOIN address k ON k.address_id = e.corp_address_id ORDER BY e.code`),
        businessPlaces: await q(`SELECT b.code, e.code AS le, b.gstin, b.state_code, b.name, b.sap_code, b.tds_section, b.active, ${addrSql('a')} AS address
                                   FROM business_place b JOIN legal_entity e ON e.le_id = b.le_id LEFT JOIN address a ON a.address_id = b.address_id
                                  ORDER BY e.code, b.code`),
        plants: await q(`SELECT p.code, p.name, e.code AS le, b.code AS business_place, p.function::text AS function, p.contact_name, p.contact_phone,
                                p.active, ${addrSql('a')} AS address, pc.code AS profit_centre,
                                coalesce((SELECT array_agg(x.code ORDER BY NOT x.is_primary, x.code) FROM profit_centre x WHERE x.plant_id = p.plant_id), '{}') AS profit_centres,
                                coalesce((SELECT array_agg(d.letter ORDER BY d.letter) FROM plant_department d WHERE d.plant_id = p.plant_id), '{}') AS departments
                           FROM plant p JOIN legal_entity e ON e.le_id = p.le_id JOIN business_place b ON b.bplace_id = p.bplace_id
                           LEFT JOIN address a ON a.address_id = p.address_id LEFT JOIN profit_centre pc ON pc.plant_id = p.plant_id AND pc.is_primary
                          ORDER BY p.code`),
        segments: await q(`SELECT s.code, s.name, s.kind::text AS kind, s.description, s.active,
                                  (SELECT count(*)::int FROM profit_centre p WHERE p.segment_id = s.segment_id OR p.product_segment_id = s.segment_id) AS profit_centres
                             FROM segment s ORDER BY s.kind, s.code`),
        profitCentres: await q(`SELECT pc.code, pc.name, pc.description, NOT pc.blocked AS active, pc.is_primary, pc.valid_from::text, pc.valid_to::text, pc.renew, u.code AS segment, g.code AS product_group,
                                       pl.code AS plant, e.code AS le,
                                       (SELECT count(*)::int FROM cost_centre cc WHERE cc.pc_id = pc.pc_id) AS cost_centres,
                                       EXISTS (SELECT 1 FROM journal_line l WHERE l.pc_id = pc.pc_id) AS has_postings
                                  FROM profit_centre pc JOIN segment u ON u.segment_id = pc.segment_id JOIN segment g ON g.segment_id = pc.product_segment_id
                                  JOIN plant pl ON pl.plant_id = pc.plant_id JOIN legal_entity e ON e.le_id = pl.le_id ORDER BY pc.code`),
        departments: await q(`SELECT d.letter, d.name, d.description, d.sort_order, d.active,
                                     coalesce((SELECT array_agg(e.code ORDER BY e.code) FROM le_department x JOIN legal_entity e ON e.le_id = x.le_id
                                                WHERE x.letter = d.letter), '{}') AS legal_entities,
                                     (SELECT count(*)::int FROM cc_template t WHERE t.tenant_id = d.tenant_id AND t.letter = d.letter) AS templates,
                                     (SELECT count(*)::int FROM cost_centre c WHERE c.tenant_id = d.tenant_id AND c.dept_letter = d.letter) AS cost_centres,
                                     (SELECT count(*)::int FROM plant_department p WHERE p.tenant_id = d.tenant_id AND p.letter = d.letter) AS plants
                                FROM cc_department d ORDER BY d.sort_order, d.letter`),
        costCentres: await q(`SELECT cc.code, cc.name, cc.description, NOT cc.blocked AS active, cc.valid_from::text, cc.valid_to::text, cc.renew, cc.dept_letter, d.name AS department, pc.code AS profit_centre,
                                     EXISTS (SELECT 1 FROM journal_line l WHERE l.cc_id = cc.cc_id) AS has_postings
                                FROM cost_centre cc JOIN profit_centre pc ON pc.pc_id = cc.pc_id
                                LEFT JOIN cc_department d ON d.tenant_id = cc.tenant_id AND d.letter = cc.dept_letter ORDER BY cc.code`),
      };
    });
  }

  // ---------------------------------------------------------------- group
  @Put('group')
  saveGroup(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    const g = GroupIn.parse(body);
    return this.db.withContext(ctx, async (c) => {
      await requireMaster(c);
      const cur = (await c.query(`SELECT address_id FROM tenant WHERE tenant_id = current_tenant()`)).rows[0];
      const addr = await saveAddress(c, cur.address_id, g.address);
      await c.query(`UPDATE tenant SET name = $1, description = $2, website = $3, contact_name = $4, contact_email = $5, contact_phone = $6,
                            address_id = CASE WHEN $7::boolean THEN $8::uuid ELSE address_id END
                      WHERE tenant_id = current_tenant()`,
        [g.name, g.description, g.website, g.contactName, g.contactEmail, g.contactPhone, addr !== undefined, addr ?? null]);
      return { saved: true };
    });
  }

  // ---------------------------------------------------------------- legal entities
  @Post('legal-entities')
  addLe(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    const e = LeIn.parse(body);
    return this.db.withContext(ctx, async (c) => {
      await requireMaster(c);
      const reg = await saveAddress(c, null, e.regAddress);
      const corp = await saveAddress(c, null, e.corpAddress);
      const le = (await c.query(
        `INSERT INTO legal_entity (tenant_id, code, short_code, name, pan, entity_type, registration_no, tan, incorporation_date,
                                   reg_address_id, corp_address_id, contact_name, contact_designation, contact_email, contact_phone, website,
                                   jv_threshold_inr, cutover_date, independent_rollout)
         VALUES (current_tenant(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, coalesce($16, 0), $17, coalesce($18, false))
         RETURNING le_id, code`,
        [e.code, e.shortCode, e.name, e.pan, e.entityType, e.registrationNo, e.tan, e.incorporationDate, reg ?? null, corp ?? null,
         e.contactName, e.contactDesignation, e.contactEmail, e.contactPhone, e.website, e.jvThresholdInr ?? null, e.cutoverDate,
         e.independentRollout ?? null])).rows[0];
      // the current fiscal year's periods (closed until opened in OB52)
      const now = new Date(); const fy = now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1;
      await c.query(`SELECT create_fiscal_year(current_tenant(), $1, $2::smallint)`, [le.le_id, fy]);
      return { code: le.code, fiscalYear: fy };
    });
  }

  @Put('legal-entities/:code')
  changeLe(@Ctx() ctx: RequestContext, @Param('code') code: string, @Body() body: unknown) {
    const e = LeIn.omit({ code: true }).parse(body);
    return this.db.withContext(ctx, async (c) => {
      await requireMaster(c);
      const cur = (await c.query(`SELECT le_id, reg_address_id, corp_address_id FROM legal_entity WHERE code = $1`, [code])).rows[0];
      if (!cur) throw new NotFoundException({ code: 'ERP-ORG-031', message: `legal entity ${code} not found` });
      const reg = await saveAddress(c, cur.reg_address_id, e.regAddress);
      const corp = e.corpAddress === null ? null : await saveAddress(c, cur.corp_address_id, e.corpAddress);
      await c.query(
        `UPDATE legal_entity SET short_code = $2, name = $3, pan = $4, entity_type = $5, registration_no = $6, tan = $7, incorporation_date = $8,
                reg_address_id = CASE WHEN $9::boolean THEN $10::uuid ELSE reg_address_id END,
                corp_address_id = CASE WHEN $11::boolean THEN $12::uuid ELSE corp_address_id END,
                contact_name = $13, contact_designation = $14, contact_email = $15, contact_phone = $16, website = $17,
                jv_threshold_inr = coalesce($18, jv_threshold_inr), cutover_date = $19, independent_rollout = coalesce($20, independent_rollout)
          WHERE le_id = $1`,
        [cur.le_id, e.shortCode, e.name, e.pan, e.entityType, e.registrationNo, e.tan, e.incorporationDate,
         reg !== undefined, reg ?? null, e.corpAddress !== undefined, corp ?? null,
         e.contactName, e.contactDesignation, e.contactEmail, e.contactPhone, e.website, e.jvThresholdInr ?? null, e.cutoverDate,
         e.independentRollout ?? null]);
      if (e.corpAddress === null && cur.corp_address_id) await c.query(`DELETE FROM address WHERE address_id = $1 AND NOT EXISTS (SELECT 1 FROM legal_entity WHERE corp_address_id = $1)`, [cur.corp_address_id]);
      return { code, saved: true };
    });
  }

  @Delete('legal-entities/:code')
  deleteLe(@Ctx() ctx: RequestContext, @Param('code') code: string, @Body() body: unknown) {
    return this.db.withContext(ctx, (c) => requestDelete(c, 'legal_entity', code, body));
  }


  // ---------------------------------------------------------------- business places (GSTINs)
  @Post('business-places')
  addBplace(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    const b = BplaceIn.parse(body);
    return this.db.withContext(ctx, async (c) => {
      await requireMaster(c);
      const addr = await saveAddress(c, null, b.address);
      return (await c.query(
        `INSERT INTO business_place (tenant_id, le_id, code, gstin, name, sap_code, tds_section, address_id)
         SELECT current_tenant(), le_id, $2, $3, $4, $5, $6, $7 FROM legal_entity WHERE code = $1 RETURNING code`,
        [b.le, b.code, b.gstin, b.name, b.sapCode, b.tdsSection, addr ?? null])).rows[0]
        ?? (() => { throw new NotFoundException({ code: 'ERP-ORG-031', message: `legal entity ${b.le} not found` }); })();
    });
  }

  @Put('business-places/:code')
  changeBplace(@Ctx() ctx: RequestContext, @Param('code') code: string, @Body() body: unknown) {
    const b = BplaceIn.pick({ name: true, sapCode: true, tdsSection: true, address: true }).parse(body);
    return this.db.withContext(ctx, async (c) => {
      await requireMaster(c);
      const cur = (await c.query(`SELECT bplace_id, address_id FROM business_place WHERE code = $1`, [code])).rows[0];
      if (!cur) throw new NotFoundException({ code: 'ERP-ORG-031', message: `GSTIN ${code} not found` });
      const addr = await saveAddress(c, cur.address_id, b.address);
      await c.query(`UPDATE business_place SET name = $2, sap_code = $3, tds_section = $4,
                            address_id = CASE WHEN $5::boolean THEN $6::uuid ELSE address_id END WHERE bplace_id = $1`,
        [cur.bplace_id, b.name, b.sapCode, b.tdsSection, addr !== undefined, addr ?? null]);
      return { code, saved: true };
    });
  }

  @Delete('business-places/:code')
  deleteBplace(@Ctx() ctx: RequestContext, @Param('code') code: string, @Body() body: unknown) {
    return this.db.withContext(ctx, (c) => requestDelete(c, 'business_place', code, body));
  }


  // ---------------------------------------------------------------- plants (and the profit centre each adopts)
  /** Create or change the plant's profit centre: plant + segment + product group. */
  private async adoptPc(c: PoolClient, plantId: string, segment?: string | null, productGroup?: string | null, description?: string | null) {
    if (!segment && !productGroup) return null;
    if (!segment || !productGroup) {
      throw new UnprocessableEntityException({ code: 'ERP-ORG-032', message: 'choose both a segment and a product group for the plant\'s profit centre' });
    }
    const parts = (await c.query(
      `SELECT pl.code AS plant, pl.name AS plant_name, u.segment_id AS u, u.name AS u_name, g.segment_id AS g, g.name AS g_name
         FROM plant pl, segment u, segment g
        WHERE pl.plant_id = $1 AND u.kind = 'unit' AND u.code = $2 AND g.kind = 'product' AND g.code = $3`,
      [plantId, segment, productGroup])).rows[0];
    if (!parts) throw new NotFoundException({ code: 'ERP-ORG-031', message: 'segment or product group not found' });
    const code = parts.plant + segment + productGroup;
    const name = `${parts.plant_name} - ${parts.u_name.toLowerCase()}, ${parts.g_name.toLowerCase()}`.slice(0, 80);
    const definition = description?.trim() || `${parts.u_name} of ${parts.g_name.toLowerCase()} at ${parts.plant_name}.`;
    // the plant form sets the plant's primary profit centre; further lines of business are added as profit centres
    const same = (await c.query(`SELECT pc_id, is_primary FROM profit_centre WHERE plant_id = $1 AND code = $2`, [plantId, code])).rows[0];
    if (same) {
      if (!same.is_primary) await c.query(`SELECT set_primary_profit_centre($1)`, [same.pc_id]);
      return code;
    }
    const cur = (await c.query(`SELECT pc_id, code FROM profit_centre WHERE plant_id = $1 AND is_primary`, [plantId])).rows[0];
    if (!cur) {
      await c.query(`INSERT INTO profit_centre (tenant_id, segment_id, product_segment_id, plant_id, code, name, description)
                     VALUES (current_tenant(), $1, $2, $3, $4, $5, $6)`, [parts.u, parts.g, plantId, code, name, definition]);
    } else if (cur.code !== code) {
      await c.query(`UPDATE profit_centre SET segment_id = $2, product_segment_id = $3, code = $4, name = $5, description = $6 WHERE pc_id = $1`,
        [cur.pc_id, parts.u, parts.g, code, name, definition]);
    }
    return code;
  }

  /** Replace the plant's department list (not sent = unchanged). */
  private async saveDepartments(c: PoolClient, plantId: string, letters?: string[]) {
    if (!letters) return;
    await c.query(`DELETE FROM plant_department WHERE plant_id = $1 AND NOT (letter = ANY ($2::char(1)[]))`, [plantId, letters]);
    await c.query(`INSERT INTO plant_department (tenant_id, plant_id, letter)
                   SELECT current_tenant(), $1, x FROM unnest($2::char(1)[]) x ON CONFLICT DO NOTHING`, [plantId, letters]);
  }

  @Post('plants')
  addPlant(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    const p = PlantIn.parse(body);
    return this.db.withContext(ctx, async (c) => {
      await requireMaster(c);
      const addr = await saveAddress(c, null, p.address);
      const row = (await c.query(
        `INSERT INTO plant (tenant_id, le_id, bplace_id, code, name, function, address_id, contact_name, contact_phone)
         SELECT current_tenant(), e.le_id, b.bplace_id, $3 || e.short_code, $4, $5, $6, $7, $8
           FROM legal_entity e JOIN business_place b ON b.le_id = e.le_id WHERE e.code = $1 AND b.code = $2 RETURNING plant_id, code`,
        [p.le, p.businessPlace, p.number, p.name, p.function ?? null, addr ?? null, p.contactName, p.contactPhone])).rows[0];
      if (!row) throw new NotFoundException({ code: 'ERP-ORG-031', message: `GSTIN ${p.businessPlace} of ${p.le} not found` });
      await this.saveDepartments(c, row.plant_id, p.departments);
      const profitCentre = await this.adoptPc(c, row.plant_id, p.segment, p.productGroup, p.pcDescription);
      return { code: row.code, profitCentre };
    });
  }

  @Put('plants/:code')
  changePlant(@Ctx() ctx: RequestContext, @Param('code') code: string, @Body() body: unknown) {
    const p = PlantIn.pick({ name: true, function: true, address: true, contactName: true, contactPhone: true, segment: true, productGroup: true, departments: true, pcDescription: true }).parse(body);
    return this.db.withContext(ctx, async (c) => {
      await requireMaster(c);
      const cur = (await c.query(`SELECT plant_id, address_id FROM plant WHERE code = $1`, [code])).rows[0];
      if (!cur) throw new NotFoundException({ code: 'ERP-ORG-031', message: `plant ${code} not found` });
      const addr = await saveAddress(c, cur.address_id, p.address);
      await c.query(`UPDATE plant SET name = $2, function = $3, contact_name = $4, contact_phone = $5,
                            address_id = CASE WHEN $6::boolean THEN $7::uuid ELSE address_id END WHERE plant_id = $1`,
        [cur.plant_id, p.name, p.function ?? null, p.contactName, p.contactPhone, addr !== undefined, addr ?? null]);
      await this.saveDepartments(c, cur.plant_id, p.departments);
      const profitCentre = await this.adoptPc(c, cur.plant_id, p.segment, p.productGroup, p.pcDescription);
      return { code, profitCentre, saved: true };
    });
  }

  @Delete('plants/:code')
  deletePlant(@Ctx() ctx: RequestContext, @Param('code') code: string, @Body() body: unknown) {
    return this.db.withContext(ctx, (c) => requestDelete(c, 'plant', code, body));
  }


  // ---------------------------------------------------------------- segments ('unit') and product groups ('product')
  @Post('segments/:kind')
  addSegment(@Ctx() ctx: RequestContext, @Param('kind') kind: string, @Body() body: unknown) {
    const k = z.enum(['unit', 'product']).parse(kind); const s = SegmentIn.parse(body);
    return this.db.withContext(ctx, async (c) => {
      await requireMaster(c);
      return (await c.query(`INSERT INTO segment (tenant_id, code, name, kind, description) VALUES (current_tenant(), $1, $2, $3, $4) RETURNING code, kind`,
        [s.code, s.name, k, s.description])).rows[0];
    });
  }

  @Put('segments/:kind/:code')
  changeSegment(@Ctx() ctx: RequestContext, @Param('kind') kind: string, @Param('code') code: string, @Body() body: unknown) {
    const k = z.enum(['unit', 'product']).parse(kind); const s = SegmentIn.omit({ code: true }).parse(body);
    return this.db.withContext(ctx, async (c) => {
      await requireMaster(c);
      const r = await c.query(`UPDATE segment SET name = $3, description = $4 WHERE kind = $1 AND code = $2`, [k, code, s.name, s.description]);
      if (!r.rowCount) throw new NotFoundException({ code: 'ERP-ORG-031', message: `${code} not found` });
      return { code, saved: true };
    });
  }

  @Delete('segments/:kind/:code')
  deleteSegment(@Ctx() ctx: RequestContext, @Param('kind') kind: string, @Param('code') code: string, @Body() body: unknown) {
    return this.db.withContext(ctx, (c) => requestDelete(c, z.enum(['unit', 'product']).parse(kind) === 'unit' ? 'segment' : 'product_group', code, body));
  }


  // ---------------------------------------------------------------- profit centres (plant + segment + product group)
  @Post('profit-centres')
  addPc(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    const p = PcIn.parse(body);
    return this.db.withContext(ctx, async (c) => {
      await requireMaster(c);
      return (await c.query(
        `INSERT INTO profit_centre (tenant_id, segment_id, product_segment_id, plant_id, code, name, description, valid_from, valid_to, renew)
         SELECT current_tenant(), u.segment_id, g.segment_id, pl.plant_id, pl.code || u.code || g.code, $4, $5,
                coalesce($6::date, DATE '2000-04-01'), $7::date, coalesce($8, 'none')
           FROM plant pl, segment u, segment g
          WHERE pl.code = $1 AND u.kind = 'unit' AND u.code = $2 AND g.kind = 'product' AND g.code = $3 RETURNING code`,
        [p.plant, p.segment, p.productGroup, p.name, p.description, p.validFrom ?? null, p.validTo ?? null, p.renew ?? null])).rows[0]
        ?? (() => { throw new NotFoundException({ code: 'ERP-ORG-031', message: 'plant, segment or product group not found' }); })();
    });
  }

  /** Make this profit centre its plant's primary one (for plant-wide items). */
  @Post('profit-centres/:code/primary')
  primaryPc(@Ctx() ctx: RequestContext, @Param('code') code: string) {
    return this.db.withContext(ctx, async (c) => {
      await requireMaster(c);
      const pc = (await c.query(`SELECT pc_id FROM profit_centre WHERE code = $1`, [code])).rows[0];
      if (!pc) throw new NotFoundException({ code: 'ERP-ORG-031', message: `profit centre ${code} not found` });
      await c.query(`SELECT set_primary_profit_centre($1)`, [pc.pc_id]);
      return { code, primary: true };
    });
  }

  @Put('profit-centres/:code')
  changePc(@Ctx() ctx: RequestContext, @Param('code') code: string, @Body() body: unknown) {
    const p = PcIn.omit({ plant: true }).parse(body);
    return this.db.withContext(ctx, async (c) => {
      await requireMaster(c);
      const r = (await c.query(
        `UPDATE profit_centre pc SET segment_id = u.segment_id, product_segment_id = g.segment_id,
                code = pl.code || u.code || g.code, name = $4, description = $5,
                valid_from = coalesce($6::date, pc.valid_from), valid_to = CASE WHEN $9 THEN $7::date ELSE pc.valid_to END, renew = coalesce($8, pc.renew)
           FROM plant pl, segment u, segment g
          WHERE pc.code = $1 AND pl.plant_id = pc.plant_id AND u.kind = 'unit' AND u.code = $2 AND g.kind = 'product' AND g.code = $3
         RETURNING pc.code`, [code, p.segment, p.productGroup, p.name, p.description, p.validFrom ?? null, p.validTo ?? null, p.renew ?? null,
                              Object.prototype.hasOwnProperty.call(body ?? {}, 'validTo')])).rows[0];
      if (!r) throw new NotFoundException({ code: 'ERP-ORG-031', message: 'profit centre, segment or product group not found' });
      return { code: r.code, saved: true };
    });
  }

  @Delete('profit-centres/:code')
  deletePc(@Ctx() ctx: RequestContext, @Param('code') code: string, @Body() body: unknown) {
    return this.db.withContext(ctx, (c) => requestDelete(c, 'profit_centre', code, body));
  }


  // ---------------------------------------------------------------- cost centres
  /** Allocate catalogue entries (dxx) to a profit centre. Name and definition come from the catalogue. */
  @Post('cost-centres')
  addCc(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    const cc = CcIn.parse(body);
    const entries = cc.entries ?? (cc.department && cc.num ? [`${cc.department}${cc.num}`] : []);
    return this.db.withContext(ctx, async (c) => {
      const pc = (await c.query(`SELECT pc_id FROM profit_centre WHERE code = $1`, [cc.profitCentre])).rows[0];
      if (!pc) throw new NotFoundException({ code: 'ERP-ORG-031', message: `profit centre ${cc.profitCentre} not found` });
      const n = (await c.query(`SELECT allocate_cost_centres($1, $2::text[]) AS n`, [pc.pc_id, entries])).rows[0].n;
      return { profitCentre: cc.profitCentre, allocated: n, codes: entries.map((e) => `${cc.profitCentre}${e}`) };
    });
  }

  /** Name and definition belong to the catalogue entry: change them there. */
  @Put('cost-centres/:code')
  changeCc(@Param('code') code: string) {
    throw new UnprocessableEntityException({ code: 'ERP-ORG-043',
      message: `The name and definition of ${code} come from its catalogue entry; change the entry in the cost centre catalogue` });
  }

  /** Validity of a cost centre (its name and definition come from the catalogue). */
  @Put('cost-centres/:code/validity')
  ccValidity(@Ctx() ctx: RequestContext, @Param('code') code: string, @Body() body: unknown) {
    const v = ValidityIn.parse(body);
    return this.db.withContext(ctx, async (c) => {
      await requireMaster(c);
      const r = (await c.query(`UPDATE cost_centre SET valid_from = coalesce($2::date, valid_from),
                                  valid_to = CASE WHEN $5 THEN $3::date ELSE valid_to END, renew = coalesce($4, renew)
                                 WHERE code = $1 RETURNING code, valid_from, valid_to, renew`,
        [code, v.validFrom ?? null, v.validTo ?? null, v.renew ?? null, Object.prototype.hasOwnProperty.call(body ?? {}, 'validTo')])).rows[0];
      if (!r) throw new NotFoundException({ code: 'ERP-ORG-031', message: `cost centre ${code} not found` });
      return r;
    });
  }

  /** Roll over every validity that repeats (monthly / quarterly / yearly) so it covers the given date. */
  @Post('validity/rollover')
  rollover(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    const { asOf } = z.object({ asOf: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }).parse(body ?? {});
    return this.db.withContext(ctx, async (c) => (await c.query(`SELECT * FROM rollover_validity(coalesce($1::date, current_date))`, [asOf ?? null])).rows);
  }

  @Delete('cost-centres/:code')
  deleteCc(@Ctx() ctx: RequestContext, @Param('code') code: string, @Body() body: unknown) {
    return this.db.withContext(ctx, (c) => requestDelete(c, 'cost_centre', code, body));
  }


  // ---------------------------------------------------------------- departments (group list, per-LE availability)
  @Post('departments')
  addDept(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    const dp = DeptIn.parse(body);
    return this.db.withContext(ctx, async (c) => {
      await requireMaster(c);
      await c.query(`INSERT INTO cc_department (tenant_id, letter, name, description, sort_order)
                     SELECT current_tenant(), $1, $2, $3, coalesce(max(sort_order), 0) + 1 FROM cc_department`, [dp.letter, dp.name, dp.description?.trim() || null]);
      return { letter: dp.letter };
    });
  }

  @Put('departments/:letter')
  changeDept(@Ctx() ctx: RequestContext, @Param('letter') letter: string, @Body() body: unknown) {
    const dp = DeptIn.omit({ letter: true }).parse(body);
    return this.db.withContext(ctx, async (c) => {
      await requireMaster(c);
      const r = await c.query(`UPDATE cc_department SET name = $2, description = $3 WHERE letter = $1`, [letter, dp.name, dp.description?.trim() || null]);
      if (!r.rowCount) throw new NotFoundException({ code: 'ERP-ORG-031', message: `department ${letter} not found` });
      return { letter, saved: true };
    });
  }

  /** Rearrange: the full list of letters in the new order. */
  @Put('departments-order')
  orderDepts(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    const { letters } = z.object({ letters: z.array(z.string().regex(/^[A-Z]$/)).min(1).max(26) }).parse(body);
    return this.db.withContext(ctx, async (c) => {
      await requireMaster(c);
      await c.query(`UPDATE cc_department d SET sort_order = x.n FROM unnest($1::char(1)[]) WITH ORDINALITY x(letter, n) WHERE d.letter = x.letter`, [letters]);
      return { order: letters };
    });
  }

  /** Which departments a legal entity may use (replaces the list). */
  @Put('legal-entities/:code/departments')
  leDepts(@Ctx() ctx: RequestContext, @Param('code') code: string, @Body() body: unknown) {
    const { letters } = z.object({ letters: z.array(z.string().regex(/^[A-Z]$/)).max(26) }).parse(body);
    return this.db.withContext(ctx, async (c) => {
      await requireMaster(c);
      const le = (await c.query(`SELECT le_id FROM legal_entity WHERE code = $1`, [code])).rows[0];
      if (!le) throw new NotFoundException({ code: 'ERP-ORG-031', message: `legal entity ${code} not found` });
      await c.query(`DELETE FROM le_department WHERE le_id = $1 AND NOT (letter = ANY ($2::char(1)[]))`, [le.le_id, letters]);
      await c.query(`INSERT INTO le_department (tenant_id, le_id, letter) SELECT current_tenant(), $1, x FROM unnest($2::char(1)[]) x ON CONFLICT DO NOTHING`, [le.le_id, letters]);
      return { code, letters };
    });
  }

  @Delete('departments/:letter')
  deleteDept(@Ctx() ctx: RequestContext, @Param('letter') letter: string, @Body() body: unknown) {
    return this.db.withContext(ctx, (c) => requestDelete(c, 'department', letter, body));
  }


  // ---------------------------------------------------------------- activate / deactivate (any object)
  /** What a delete or deactivation of this record touches: blockers to roll back first, and what goes with it. */
  @Get('impact/:object/:code')
  impact(@Ctx() ctx: RequestContext, @Param('object') object: string, @Param('code') code: string, @Query('action') action = 'delete') {
    return this.db.withContext(ctx, async (c) =>
      (await c.query(`SELECT kind, n, codes, effect FROM org_impact($1, $2, $3)`, [object, code, action])).rows);
  }

  @Post(':object/:code/active')
  setActive(@Ctx() ctx: RequestContext, @Param('object') object: string, @Param('code') code: string, @Body() body: unknown) {
    const { active, withChildren } = ActiveIn.parse(body);
    const objectOf: Record<string, string> = { 'legal-entities': 'legal_entity', 'business-places': 'business_place', plants: 'plant', 'profit-centres': 'profit_centre' };
    const sql: Record<string, string> = {
      'legal-entities': `UPDATE legal_entity SET active = $2 WHERE code = $1`,
      'business-places': `UPDATE business_place SET active = $2 WHERE code = $1`,
      plants: `UPDATE plant SET active = $2 WHERE code = $1`,
      'profit-centres': `UPDATE profit_centre SET blocked = NOT $2 WHERE code = $1`,
      'cost-centres': `UPDATE cost_centre SET blocked = NOT $2 WHERE code = $1`,
      'segments-unit': `UPDATE segment SET active = $2 WHERE kind = 'unit' AND code = $1`,
      'segments-product': `UPDATE segment SET active = $2 WHERE kind = 'product' AND code = $1`,
      departments: `UPDATE cc_department SET active = $2 WHERE letter = $1`,
    };
    if (!sql[object]) throw new NotFoundException({ code: 'ERP-ORG-031', message: `unknown object ${object}` });
    return this.db.withContext(ctx, async (c) => {
      await requireMaster(c);
      // deactivating a parent takes its active children with it: the caller must confirm what that touches
      let rolledDown: any[] = [];
      if (!active && objectOf[object]) {
        rolledDown = (await c.query(`SELECT kind, n, codes FROM org_impact($1, $2, 'deactivate') WHERE effect = 'with'`, [objectOf[object], code])).rows;
        if (rolledDown.length && !withChildren) {
          throw new UnprocessableEntityException({ code: 'ERP-ORG-052',
            message: `Deactivating ${code} also deactivates ${rolledDown.map((x) => `${x.n} ${x.kind} (${x.codes})`).join('; ')}. Confirm to go ahead`,
            children: rolledDown });
        }
      }
      const r = await c.query(sql[object], [code, active]);
      if (!r.rowCount) throw new NotFoundException({ code: 'ERP-ORG-031', message: `${code} not found` });
      return { code, active, alsoDeactivated: rolledDown };
    });
  }
}
