import { Body, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Post, Put, Query, Res, UseGuards } from '@nestjs/common';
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
  docType: z.enum(['JV', 'OB', 'OC']).default('JV'),
  correctsDocId: z.string().uuid().optional(),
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
  .refine((j) => (j.docType === 'OC') === !!j.correctsDocId, 'correctsDocId is required for an opening balance correction (OC) and only for it')
  .refine((j) => !j.specialPeriod || j.fiscalYear, 'fiscalYear is required with a special period');

const NoteIn = z.object({ note: z.string().max(500).optional() });
const EvidenceIn = z.object({
  fileName: z.string().min(1).max(200),
  contentType: z.string().regex(/^[\w.+-]+\/[\w.+-]+$/).max(100),
  contentBase64: z.string().min(4),
  note: z.string().max(500).optional(),
});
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
                                     doc_rate, fiscal_year, period, reference, header_text, corrects_doc, created_by)
         VALUES (current_tenant(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, current_app_user())
         RETURNING doc_id`,
        [le.le_id, j.docType, j.docDate, j.postingDate, j.currency.toUpperCase(), j.rateType, j.docRate ?? null,
         j.fiscalYear ?? null, j.specialPeriod ?? null, j.reference ?? null, j.headerText ?? null, j.correctsDocId ?? null]);
      await this.writeLines(c, h.rows[0].doc_id, le.le_id, j.lines);
      return this.load(c, h.rows[0].doc_id);
    });
  }

  /** Edit own draft or rejected journal: header fields and all lines are replaced (journal.edit). */
  @Put(':id')
  async edit(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const j = JournalIn.parse(body);
    return this.db.withContext(ctx, async (c) => {
      const cur = await this.exists(c, id);
      if (!['draft', 'rejected'].includes(cur.status)) throw new UnprocessableCode('ERP-WF-011', 'only a draft or rejected journal can be edited');
      if (cur.created_by !== ctx.userId) throw new UnprocessableCode('ERP-WF-012', 'only the maker can edit a journal');
      const allowed = (await c.query(`SELECT user_can(current_app_user(), $1, 'journal.edit') OR user_can(current_app_user(), $1, 'migration.manage') AS ok`, [cur.le_id])).rows[0].ok;
      if (!allowed) throw new UnprocessableCode('ERP-WF-013', 'journal.edit needed');
      const le = await one(c, 'SELECT le_id FROM legal_entity WHERE code = $1', [j.leCode], `Legal entity ${j.leCode}`);
      if (le.le_id !== cur.le_id) throw new UnprocessableCode('ERP-WF-014', 'the legal entity of a journal cannot change');
      if (j.docType !== cur.doc_type) throw new UnprocessableCode('ERP-WF-015', 'the document type of a journal cannot change');
      await c.query(
        `UPDATE journal_header SET doc_date = $2, posting_date = $3, doc_currency = $4, rate_type = $5, doc_rate = $6,
                fiscal_year = $7, period = $8, reference = $9, header_text = $10, corrects_doc = $11 WHERE doc_id = $1`,
        [id, j.docDate, j.postingDate, j.currency.toUpperCase(), j.rateType, j.docRate ?? null, j.fiscalYear ?? null,
         j.specialPeriod ?? null, j.reference ?? null, j.headerText ?? null, j.correctsDocId ?? null]);
      await c.query('DELETE FROM journal_line WHERE doc_id = $1', [id]);
      await this.writeLines(c, id, cur.le_id, j.lines);
      return this.load(c, id);
    });
  }

  @Post(':id/discard')
  discard(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.withContext(ctx, async (c) => {
      await this.exists(c, id);
      await c.query('SELECT discard_journal($1)', [id]);
      return this.load(c, id);
    });
  }

  /** Attach an evidence file (base64, max 10 MB). Evidence is append-only: it can never be changed or removed. */
  @Post(':id/evidence')
  addEvidence(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const e = EvidenceIn.parse(body);
    const bytes = Buffer.from(e.contentBase64, 'base64');
    if (!bytes.length || bytes.length > 10 * 1024 * 1024) throw new UnprocessableCode('ERP-EV-001', 'file must be between 1 byte and 10 MB');
    return this.db.withContext(ctx, async (c) => {
      const cur = await this.exists(c, id);
      const ok = (await c.query(`SELECT user_can(current_app_user(), $1, 'journal.create') OR user_can(current_app_user(), $1, 'migration.manage')
                                     OR user_can(current_app_user(), $1, 'journal.approve') AS ok`, [cur.le_id])).rows[0].ok;
      if (!ok) throw new UnprocessableCode('ERP-EV-002', 'you may not add evidence in this LE');
      const r = await c.query(
        `INSERT INTO journal_evidence (tenant_id, doc_id, file_name, content_type, size_bytes, sha256, content, note, uploaded_by)
         VALUES (current_tenant(), $1, $2, $3, $4, sha256($5), $5, $6, current_app_user())
         RETURNING evidence_id, file_name, content_type, size_bytes, encode(sha256, 'hex') AS sha256, note, uploaded_at`,
        [id, e.fileName, e.contentType, bytes.length, bytes, e.note ?? null]);
      return r.rows[0];
    });
  }

  @Get(':id/evidence')
  listEvidence(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.withContext(ctx, async (c) => (await c.query(
      `SELECT e.evidence_id, e.file_name, e.content_type, e.size_bytes, encode(e.sha256, 'hex') AS sha256, e.note,
              e.uploaded_at, u.display_name AS uploaded_by_name
         FROM journal_evidence e JOIN app_user u ON u.user_id = e.uploaded_by WHERE e.doc_id = $1 ORDER BY e.uploaded_at`, [id])).rows);
  }

  @Get(':id/evidence/:eid')
  async downloadEvidence(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string,
                         @Param('eid', ParseUUIDPipe) eid: string, @Res() res: any) {
    const row = await this.db.withContext(ctx, async (c) => (await c.query(
      'SELECT file_name, content_type, content FROM journal_evidence WHERE doc_id = $1 AND evidence_id = $2', [id, eid])).rows[0]);
    if (!row) throw new NotFoundException({ code: 'ERP-REQ-404', message: 'Evidence not found' });
    res.setHeader('content-type', row.content_type);
    res.setHeader('content-disposition', `attachment; filename="${String(row.file_name).replace(/[^\w.\- ]/g, '_')}"`);
    res.setHeader('x-content-type-options', 'nosniff');
    res.send(row.content);
  }

  private async writeLines(c: PoolClient, docId: string, leId: string, lines: z.infer<typeof LineIn>[]) {
    let lineNo = 0;
    for (const l of lines) {
      lineNo += 1;
      const acct = await one(c, `SELECT account_id FROM gl_account WHERE code = $1`, [l.accountCode], `Line ${lineNo}: account ${l.accountCode}`);
      const bp = await one(c, `SELECT bplace_id FROM business_place WHERE code = $1`, [l.businessPlaceCode], `Line ${lineNo}: business place ${l.businessPlaceCode}`);
      const pc = await one(c, `SELECT pc_id FROM profit_centre WHERE code = $1`, [l.profitCentreCode], `Line ${lineNo}: profit centre ${l.profitCentreCode}`);
      const cc = l.costCentreCode
        ? (await one(c, `SELECT cc_id FROM cost_centre WHERE code = $1 AND le_id = $2`, [l.costCentreCode, leId], `Line ${lineNo}: cost centre ${l.costCentreCode}`)).cc_id
        : null;
      const partner = l.bpCode
        ? (await one(c, `SELECT bp_id FROM business_partner WHERE code = $1`, [l.bpCode], `Line ${lineNo}: partner ${l.bpCode}`)).bp_id
        : null;
      await c.query(
        `INSERT INTO journal_line (tenant_id, doc_id, line_no, le_id, account_id, dc, amount_doc, bplace_id, pc_id,
                                   cc_id, bp_id, bp_role, due_date, line_text)
         VALUES (current_tenant(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
        [docId, lineNo, leId, acct.account_id, l.dc, l.amount, bp.bplace_id, pc.pc_id, cc, partner,
         partner ? (l.bpRole ?? null) : null, l.dueDate ?? null, l.text ?? null]);
    }
  }

  /** List journals of an LE, newest first; filter by status. `inbox=1` = submitted by others, for checkers. */
  @Get()
  list(@Ctx() ctx: RequestContext, @Query('le') le?: string, @Query('status') status?: string,
       @Query('inbox') inbox?: string, @Query('limit') limit?: string) {
    const st = status ? status.split(',').filter((x) => /^(draft|submitted|rejected|posted|discarded)$/.test(x)) : null;
    const lim = Math.min(Math.max(Number(limit ?? 100) || 100, 1), 500);
    return this.db.withContext(ctx, async (c) => (await c.query(
      `SELECT h.doc_id, h.draft_ref, h.doc_number, h.doc_prefix, h.doc_seq, h.doc_type, h.status, e.code AS le_code, h.doc_date, h.posting_date,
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
    const r = await c.query('SELECT doc_id, status, created_by, le_id, doc_type FROM journal_header WHERE doc_id = $1', [id]);
    if (r.rowCount !== 1) throw new NotFoundException({ code: 'ERP-REQ-404', message: 'Journal not found' });
    return r.rows[0];
  }

  private async load(c: PoolClient, id: string) {
    const h = await c.query(
      `SELECT h.doc_id, h.draft_ref, h.doc_number, h.doc_type, h.status, le.code AS le_code, h.doc_date, h.posting_date,
              h.fiscal_year, h.period, h.doc_currency, h.rate_type, h.doc_rate, h.group_rate, h.reference, h.header_text,
              h.created_by, h.submitted_by, h.approved_by, h.approval_note, h.posted_at,
              h.reverses_doc, h.reversed_by, h.doc_prefix, h.doc_seq, h.corrects_doc,
              (SELECT doc_number FROM journal_header o WHERE o.doc_id = h.corrects_doc) AS corrects_doc_number,
              (SELECT count(*)::int FROM journal_evidence e WHERE e.doc_id = h.doc_id) AS evidence_count,
              le.approval_mode, le.migration_locked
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
