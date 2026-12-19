import { Body, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Post, Query, UseGuards } from '@nestjs/common';
import { PoolClient } from 'pg';
import { z } from 'zod';
import { AuthGuard, Ctx } from './context';
import { Db, RequestContext } from './db';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const money = z.union([z.string(), z.number()]).transform(String)
  .refine((v) => /^\d{1,17}(\.\d{1,2})?$/.test(v) && Number(v) > 0, 'positive amount, max 2 decimals');

const LineIn = z.object({
  accountCode: z.string().min(1),
  dc: z.enum(['D', 'C']),
  amount: money,
  businessPlaceCode: z.string().min(1),
  profitCentreCode: z.string().min(1),
  costCentreCode: z.string().optional(),
  bpCode: z.string().optional(),
  bpRole: z.enum(['customer', 'vendor']).optional(),
  dueDate: isoDate.optional(),
  text: z.string().max(200).optional(),
});

const JournalIn = z.object({
  leCode: z.string().min(1),
  docType: z.enum(['JV', 'OB']).default('JV'),
  docDate: isoDate,
  postingDate: isoDate,
  currency: z.string().length(3).default('INR'),
  rateType: z.enum(['M', 'S']).default('M'),
  docRate: z.union([z.string(), z.number()]).transform(String).optional(),
  fiscalYear: z.number().int().optional(),
  specialPeriod: z.number().int().min(13).max(16).optional(),
  reference: z.string().max(35).optional(),
  headerText: z.string().max(500).optional(),
  lines: z.array(LineIn).min(2).max(999),
}).refine((j) => j.rateType === 'M' || j.docRate, 'docRate is required for a spot rate')
  .refine((j) => !j.specialPeriod || j.fiscalYear, 'fiscalYear is required with a special period');

const NoteIn = z.object({ note: z.string().max(500).optional() });
const RejectIn = z.object({ note: z.string().min(1).max(500) });
const ReverseIn = z.object({ postingDate: isoDate.optional(), text: z.string().max(500).optional() });

async function one<T = any>(c: PoolClient, sql: string, params: unknown[], what: string): Promise<T> {
  const r = await c.query(sql, params);
  if (r.rowCount !== 1) throw new UnprocessableCode('ERP-REQ-002', `${what} not found`);
  return r.rows[0];
}

class UnprocessableCode extends Error {
  constructor(code: string, msg: string) { super(`${code}: ${msg}`); }
}

@Controller('journals')
@UseGuards(AuthGuard)
export class JournalsController {
  constructor(private readonly db: Db) {}

  /** Create a draft journal. Codes are resolved here; rules run in the database. */
  @Post()
  async create(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    const j = JournalIn.parse(body);
    return this.db.withContext(ctx, async (c) => {
      const le = await one(c, 'SELECT le_id FROM legal_entity WHERE code = $1', [j.leCode], `Legal entity ${j.leCode}`);
      const h = await c.query(
        `INSERT INTO journal_header (tenant_id, le_id, doc_type, doc_date, posting_date, doc_currency, rate_type,
                                     doc_rate, fiscal_year, period, reference, header_text, created_by)
         VALUES (current_tenant(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, current_app_user())
         RETURNING doc_id, draft_ref`,
        [le.le_id, j.docType, j.docDate, j.postingDate, j.currency.toUpperCase(), j.rateType, j.docRate ?? null,
         j.fiscalYear ?? null, j.specialPeriod ?? null, j.reference ?? null, j.headerText ?? null]);
      const docId = h.rows[0].doc_id;
      let lineNo = 0;
      for (const l of j.lines) {
        lineNo += 1;
        const acct = await one(c, `SELECT account_id FROM gl_account WHERE code = $1`, [l.accountCode], `Line ${lineNo}: account ${l.accountCode}`);
        const bp = await one(c, `SELECT bplace_id FROM business_place WHERE code = $1`, [l.businessPlaceCode], `Line ${lineNo}: business place ${l.businessPlaceCode}`);
        const pc = await one(c, `SELECT pc_id FROM profit_centre WHERE code = $1`, [l.profitCentreCode], `Line ${lineNo}: profit centre ${l.profitCentreCode}`);
        const cc = l.costCentreCode
          ? (await one(c, `SELECT cc_id FROM cost_centre WHERE code = $1 AND le_id = $2`, [l.costCentreCode, le.le_id], `Line ${lineNo}: cost centre ${l.costCentreCode}`)).cc_id
          : null;
        const partner = l.bpCode
          ? (await one(c, `SELECT bp_id FROM business_partner WHERE code = $1`, [l.bpCode], `Line ${lineNo}: partner ${l.bpCode}`)).bp_id
          : null;
        await c.query(
          `INSERT INTO journal_line (tenant_id, doc_id, line_no, le_id, account_id, dc, amount_doc, bplace_id, pc_id,
                                     cc_id, bp_id, bp_role, due_date, line_text)
           VALUES (current_tenant(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
          [docId, lineNo, le.le_id, acct.account_id, l.dc, l.amount, bp.bplace_id, pc.pc_id, cc, partner,
           partner ? (l.bpRole ?? null) : null, l.dueDate ?? null, l.text ?? null]);
      }
      return this.load(c, docId);
    });
  }

  /** List journals of an LE, newest first; filter by status. `inbox=1` = submitted by others, for checkers. */
  @Get()
  list(@Ctx() ctx: RequestContext, @Query('le') le?: string, @Query('status') status?: string,
       @Query('inbox') inbox?: string, @Query('limit') limit?: string) {
    const st = status ? status.split(',').filter((x) => /^(draft|submitted|rejected|posted|discarded)$/.test(x)) : null;
    const lim = Math.min(Math.max(Number(limit ?? 100) || 100, 1), 500);
    return this.db.withContext(ctx, async (c) => (await c.query(
      `SELECT h.doc_id, h.draft_ref, h.doc_number, h.doc_type, h.status, e.code AS le_code, h.doc_date, h.posting_date,
              h.doc_currency, h.reference, h.header_text, journal_total_inr(h.doc_id) AS total_inr,
              mk.display_name AS created_by_name, h.created_by = current_app_user() AS mine,
              h.reversed_by IS NOT NULL AS reversed, h.created_at
         FROM journal_header h JOIN legal_entity e ON e.le_id = h.le_id
         JOIN app_user mk ON mk.user_id = h.created_by
        WHERE ($1::text IS NULL OR e.code = $1)
          AND ($2::text[] IS NULL OR h.status::text = ANY ($2))
          AND (NOT $3 OR (h.status = 'submitted' AND h.created_by <> current_app_user()))
        ORDER BY h.created_at DESC LIMIT $4`,
      [le ?? null, st, inbox === '1', lim])).rows);
  }

  @Get(':id')
  get(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.withContext(ctx, (c) => this.load(c, id));
  }

  @Post(':id/submit')
  submit(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.withContext(ctx, async (c) => {
      await this.exists(c, id);
      await c.query('SELECT submit_journal($1)', [id]);
      return this.load(c, id);
    });
  }

  @Post(':id/approve')
  approve(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const { note } = NoteIn.parse(body ?? {});
    return this.db.withContext(ctx, async (c) => {
      await this.exists(c, id);
      await c.query('SELECT approve_journal($1, $2)', [id, note ?? null]);
      return this.load(c, id);
    });
  }

  @Post(':id/reject')
  reject(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const { note } = RejectIn.parse(body ?? {});
    return this.db.withContext(ctx, async (c) => {
      await this.exists(c, id);
      await c.query('SELECT reject_journal($1, $2)', [id, note]);
      return this.load(c, id);
    });
  }

  @Post(':id/reverse')
  reverse(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const r = ReverseIn.parse(body ?? {});
    return this.db.withContext(ctx, async (c) => {
      await this.exists(c, id);
      await c.query('SELECT reverse_journal($1, coalesce($2::date, current_date), $3)', [id, r.postingDate ?? null, r.text ?? null]);
      const rv = await c.query('SELECT reversed_by FROM journal_header WHERE doc_id = $1', [id]);
      return this.load(c, rv.rows[0].reversed_by);
    });
  }

  private async exists(c: PoolClient, id: string) {
    const r = await c.query('SELECT 1 FROM journal_header WHERE doc_id = $1', [id]);
    if (r.rowCount !== 1) throw new NotFoundException({ code: 'ERP-REQ-404', message: 'Journal not found' });
  }

  private async load(c: PoolClient, id: string) {
    const h = await c.query(
      `SELECT h.doc_id, h.draft_ref, h.doc_number, h.doc_type, h.status, le.code AS le_code, h.doc_date, h.posting_date,
              h.fiscal_year, h.period, h.doc_currency, h.rate_type, h.doc_rate, h.group_rate, h.reference, h.header_text,
              h.created_by, h.submitted_by, h.approved_by, h.approval_note, h.posted_at,
              h.reverses_doc, h.reversed_by
         FROM journal_header h JOIN legal_entity le ON le.le_id = h.le_id WHERE h.doc_id = $1`, [id]);
    if (h.rowCount !== 1) throw new NotFoundException({ code: 'ERP-REQ-404', message: 'Journal not found' });
    const lines = await c.query(
      `SELECT l.line_no, a.code AS account_code, a.name AS account_name, l.dc, l.amount_doc, l.amount_local, l.amount_group,
              bp.code AS business_place_code, pc.code AS profit_centre_code, sg.code AS segment_code,
              cc.code AS cost_centre_code, p.code AS bp_code, l.bp_role, l.due_date, l.line_text
         FROM journal_line l
         JOIN gl_account a ON a.account_id = l.account_id
         JOIN business_place bp ON bp.bplace_id = l.bplace_id
         JOIN profit_centre pc ON pc.pc_id = l.pc_id
         LEFT JOIN segment sg ON sg.segment_id = l.segment_id
         LEFT JOIN cost_centre cc ON cc.cc_id = l.cc_id
         LEFT JOIN business_partner p ON p.bp_id = l.bp_id
        WHERE l.doc_id = $1 ORDER BY l.line_no`, [id]);
    return { ...h.rows[0], lines: lines.rows };
  }
}
