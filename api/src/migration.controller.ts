import { Body, Controller, Get, Param, Post, Res, UseGuards } from '@nestjs/common';
import { PoolClient } from 'pg';
import { z } from 'zod';
import { AuthGuard, Ctx } from './context';
import { absAmount, csvObjects, fromPaise, isNegative, parseAmount, toPaise } from './csv';
import { Db, RequestContext } from './db';

/* Templates the user downloads, fills from the old system, and uploads. */
const TEMPLATES: Record<string, { columns: string[]; example: string[][]; help: string }> = {
  gl: {
    columns: ['account_code', 'business_place', 'profit_centre', 'cost_centre', 'balance', 'text'],
    example: [['100100', 'XYZ-UP', '01XZAC', '', '250000.00', 'HDFC current account'], ['300100', 'XYZ-UP', '01XZAC', '', '-250000.00', 'Share capital']],
    help: 'GL balances of accounts that are not customer or vendor control accounts. Debit balances positive, credit balances negative. Cost centre only on P&L accounts.',
  },
  open_items: {
    columns: ['role', 'bp_code', 'reference', 'document_date', 'due_date', 'amount', 'business_place', 'profit_centre', 'text'],
    example: [['vendor', 'V0001', 'SKT/1123', '2026-11-12', '2026-12-27', '18500.00', 'XYZ-UP', '01XZAC', 'Freight bill'],
              ['customer', 'C0001', 'XYZ/INV/0981', '2026-11-20', '2026-12-20', '64000.00', 'XYZ-UP', '01XZAC', 'Invoice']],
    help: 'One row per unpaid invoice or advance. Amount positive = outstanding (customer owes us / we owe vendor); negative = advance.',
  },
  legacy_tb: {
    columns: ['account_code', 'balance'],
    example: [['100100', '250000.00'], ['300100', '-250000.00']],
    help: 'Closing trial balance of the old system at the cut-over date, for comparison only. Debit positive, credit negative.',
  },
};

const UploadIn = z.object({
  kind: z.enum(['gl', 'open_items', 'legacy_tb']),
  fileName: z.string().min(1).max(200),
  csv: z.string().min(1).max(8_000_000),
});
const AcceptIn = z.object({ acknowledge: z.boolean().default(false), note: z.string().max(1000).optional() });
const ResetIn = z.object({ reason: z.string().min(5).max(500) });
const LegacyIn = z.object({
  rows: z.array(z.object({
    accountCode: z.string().min(1).max(10),
    balance: z.union([z.string(), z.number()]).transform(String).refine((v) => /^-?\d{1,17}(\.\d{1,2})?$/.test(v), 'amount, max 2 decimals'),
  })).min(1).max(20000),
});

/** Thrown for file content problems; the error filter returns the rows with the code. */
class RowErrors extends Error {
  constructor(readonly rowErrors: { row: number; message: string }[]) { super('ERP-OB-020: the file has errors; nothing was loaded'); }
}

const csvCell = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

@Controller('migration')
@UseGuards(AuthGuard)
export class MigrationController {
  constructor(private readonly db: Db) {}

  @Get('templates/:kind')
  template(@Param('kind') kind: string, @Res() res: any) {
    const t = TEMPLATES[kind];
    if (!t) return res.status(404).json({ code: 'ERP-REQ-404', message: 'Unknown template' });
    res.setHeader('content-type', 'text/csv; charset=utf-8');
    res.setHeader('content-disposition', `attachment; filename="opening-${kind.replace('_', '-')}-template.csv"`);
    res.send([t.columns, ...t.example].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n');
  }

  @Get('templates')
  templates() {
    return Object.entries(TEMPLATES).map(([kind, t]) => ({ kind, columns: t.columns, help: t.help }));
  }

  /** Everything the acceptance decision needs: status, checks, staged documents, comparison. */
  @Get(':le/status')
  status(@Ctx() ctx: RequestContext, @Param('le') le: string) {
    return this.db.withContext(ctx, async (c) => {
      const e = await this.le(c, le);
      const st = (await c.query('SELECT * FROM migration_status($1)', [e.le_id])).rows[0];
      const compare = (await c.query('SELECT * FROM migration_compare($1)', [e.le_id])).rows;
      const docs = (await c.query(
        `SELECT h.doc_id, h.draft_ref, h.doc_number, h.status, h.header_text, h.created_at, u.display_name AS created_by_name,
                (SELECT count(*)::int FROM journal_line l WHERE l.doc_id = h.doc_id) AS lines,
                journal_total_inr(h.doc_id) AS total_inr
           FROM journal_header h JOIN app_user u ON u.user_id = h.created_by
          WHERE h.le_id = $1 AND h.doc_type = 'OB' AND h.status <> 'discarded' ORDER BY h.created_at`, [e.le_id])).rows;
      const checks = [
        { key: 'staged', ok: st.staged > 0 || st.locked, blocking: true, text: st.staged > 0 ? `${st.staged} document(s) with ${st.staged_lines} lines staged` : 'Nothing staged yet' },
        { key: 'drafts', ok: st.drafts === 0, blocking: true, text: st.drafts === 0 ? 'No drafts waiting' : `${st.drafts} draft(s): submit or discard them` },
        { key: 'clearing', ok: Number(st.clearing_inr) === 0, blocking: false, text: Number(st.clearing_inr) === 0 ? 'OB clearing account nets to zero' : `OB clearing account holds ${st.clearing_inr}` },
        { key: 'legacy', ok: st.legacy_rows > 0, blocking: false, text: st.legacy_rows > 0 ? `Legacy trial balance uploaded (${st.legacy_rows} accounts)` : 'No legacy trial balance uploaded for comparison' },
        { key: 'differences', ok: st.legacy_rows === 0 || st.differing === 0, blocking: false, text: st.legacy_rows === 0 ? 'Comparison not possible' : st.differing === 0 ? 'Every account matches the legacy trial balance' : `${st.differing} account(s) differ from the legacy trial balance` },
        { key: 'unmatched', ok: st.legacy_rows === 0 || st.unmatched_legacy === 0, blocking: false, text: st.unmatched_legacy === 0 ? 'Every loaded account is in the legacy trial balance' : `${st.unmatched_legacy} loaded account(s) missing from the legacy trial balance` },
      ];
      const accepted = st.locked ? (await c.query(
        `SELECT occurred_at, after_val->>'note' AS note, (SELECT display_name FROM app_user WHERE user_id = a.user_id) AS by
           FROM audit_event a WHERE action = 'migration_accepted' AND record_key = $1 ORDER BY seq DESC LIMIT 1`, [e.le_id])).rows[0] : null;
      return {
        le, cutoverDate: e.cutover_date, ...st,
        needsAcknowledgement: checks.some((k) => !k.ok && !k.blocking),
        canAccept: !st.locked && checks.every((k) => k.ok || !k.blocking),
        checks, docs, compare, accepted,
      };
    });
  }

  /** Upload one CSV. GL balances or open items become one staged OB document; legacy TB replaces the comparison. All-or-nothing. */
  @Post(':le/upload')
  upload(@Ctx() ctx: RequestContext, @Param('le') le: string, @Body() body: unknown) {
    const b = UploadIn.parse(body);
    return this.db.withContext(ctx, async (c) => {
      const e = await this.le(c, le);
      await this.guard(c, e);
      const { header, rows } = csvObjects(b.csv);
      const need = TEMPLATES[b.kind].columns.filter((col) => !['cost_centre', 'text'].includes(col));
      const missing = need.filter((col) => !header.includes(col));
      if (missing.length) throw new RowErrors([{ row: 1, message: `Missing column(s): ${missing.join(', ')}` }]);
      if (!rows.length) throw new RowErrors([{ row: 2, message: 'The file has no data rows' }]);
      if (b.kind === 'legacy_tb') return this.loadLegacy(c, e, rows);
      return this.loadOb(c, e, b.kind, b.fileName, b.csv, rows);
    });
  }

  /** JSON variant of the legacy TB upload. */
  @Post(':le/legacy-tb')
  legacy(@Ctx() ctx: RequestContext, @Param('le') le: string, @Body() body: unknown) {
    const b = LegacyIn.parse(body);
    return this.db.withContext(ctx, async (c) => {
      const e = await this.le(c, le);
      await this.guard(c, e);
      return this.loadLegacy(c, e, b.rows.map((r) => ({ account_code: r.accountCode, balance: r.balance })));
    });
  }

  @Post(':le/accept')
  accept(@Ctx() ctx: RequestContext, @Param('le') le: string, @Body() body: unknown) {
    const b = AcceptIn.parse(body ?? {});
    return this.db.withContext(ctx, async (c) => {
      const e = await this.le(c, le);
      const n = (await c.query('SELECT accept_migration($1, $2, $3) AS n', [e.le_id, b.acknowledge, b.note ?? null])).rows[0].n;
      return { le, accepted: true, documents: n };
    });
  }

  @Post(':le/reset')
  reset(@Ctx() ctx: RequestContext, @Param('le') le: string, @Body() body: unknown) {
    const b = ResetIn.parse(body);
    return this.db.withContext(ctx, async (c) => {
      const e = await this.le(c, le);
      const n = (await c.query('SELECT reset_migration($1, $2) AS n', [e.le_id, b.reason])).rows[0].n;
      return { le, deleted: n };
    });
  }

  /* ---------------------------------------------------------------- helpers */
  private async le(c: PoolClient, code: string) {
    const e = (await c.query(
      `SELECT le_id, code, cutover_date, migration_locked, user_can(current_app_user(), le_id, 'migration.manage') AS can
         FROM legal_entity WHERE code = $1`, [code])).rows[0];
    if (!e) throw new Error(`ERP-REQ-002: Legal entity ${code} not found`);
    return e;
  }

  private async guard(c: PoolClient, e: any) {
    if (!e.can) throw new Error('ERP-OB-002: migration.manage needed');
    if (e.migration_locked) throw new Error('ERP-OB-001: opening balances for this LE are already accepted');
    if (!e.cutover_date) throw new Error('ERP-OB-012: set the cut-over date of this LE first');
  }

  private async loadLegacy(c: PoolClient, e: any, rows: Record<string, string>[]) {
    const errors: { row: number; message: string }[] = [];
    const seen = new Set<string>(); let net = 0n;
    const parsed = rows.map((r, k) => {
      const amt = parseAmount(r.balance ?? '');
      if (!r.account_code) errors.push({ row: k + 2, message: 'account_code is empty' });
      if (amt === null) errors.push({ row: k + 2, message: `balance "${r.balance}" is not an amount` });
      if (seen.has(r.account_code)) errors.push({ row: k + 2, message: `account ${r.account_code} appears twice` });
      seen.add(r.account_code);
      if (amt) net += toPaise(amt);
      return { code: r.account_code, amt };
    });
    if (!errors.length && net !== 0n) errors.push({ row: 0, message: `the legacy trial balance does not net to zero (off by ${fromPaise(net)})` });
    if (errors.length) throw new RowErrors(errors);
    await c.query('DELETE FROM legacy_tb WHERE le_id = $1', [e.le_id]);
    for (const p of parsed) {
      await c.query(`INSERT INTO legacy_tb (tenant_id, le_id, account_code, balance_inr, uploaded_by)
                     VALUES (current_tenant(), $1, $2, $3, current_app_user())`, [e.le_id, p.code, p.amt]);
    }
    return { kind: 'legacy_tb', rows: parsed.length };
  }

  private async loadOb(c: PoolClient, e: any, kind: 'gl' | 'open_items', fileName: string, csv: string, rows: Record<string, string>[]) {
    const map = async (sql: string) => new Map((await c.query(sql, [e.le_id])).rows.map((r: any) => [r.code, r]));
    const accts = await map(`SELECT a.code, a.account_id, a.is_pnl, x.recon, x.is_ob_clearing, x.posting_blocked
                               FROM gl_account a JOIN gl_account_le x ON x.account_id = a.account_id WHERE x.le_id = $1`);
    const places = await map(`SELECT code, bplace_id FROM business_place WHERE le_id = $1`);
    const pcs = await map(`SELECT p.code, p.pc_id FROM profit_centre p JOIN profit_centre_le x ON x.pc_id = p.pc_id WHERE x.le_id = $1`);
    const ccs = await map(`SELECT c.code, c.cc_id, p.code AS pc_code FROM cost_centre c JOIN profit_centre p ON p.pc_id = c.pc_id WHERE c.le_id = $1`);
    const bps = new Map((await c.query(
      `SELECT b.code || '|' || r.role AS code, b.bp_id, r.recon_account FROM business_partner b JOIN bp_le_role r ON r.bp_id = b.bp_id WHERE r.le_id = $1`,
      [e.le_id])).rows.map((r: any) => [r.code, r]));
    const clearing = [...accts.values()].find((a: any) => a.is_ob_clearing) as any;
    if (!clearing) throw new Error('ERP-OB-013: no OB clearing account is set up for this LE');

    const errors: { row: number; message: string }[] = [];
    const lines: any[] = [];
    rows.forEach((r, k) => {
      const n = k + 2, err = (m: string) => errors.push({ row: n, message: m });
      const place = places.get(r.business_place) as any, pc = pcs.get(r.profit_centre) as any;
      if (!place) err(`business place "${r.business_place}" is not in ${e.code}`);
      if (!pc) err(`profit centre "${r.profit_centre}" is not assigned to ${e.code}`);
      if (kind === 'gl') {
        const a = accts.get(r.account_code) as any;
        const amt = parseAmount(r.balance ?? '');
        if (!a) return err(`account "${r.account_code}" is not open in ${e.code}`);
        if (a.recon !== 'none') return err(`account ${r.account_code} is a ${a.recon} control account; load it with the open items template`);
        if (a.is_ob_clearing) return err('do not load the OB clearing account; it balances automatically');
        if (a.posting_blocked) err(`account ${r.account_code} is blocked for posting`);
        if (amt === null) return err(`balance "${r.balance}" is not an amount`);
        if (amt === '0.00') return err('balance is zero; leave the row out');
        let cc: any = null;
        if (a.is_pnl) {
          cc = ccs.get(r.cost_centre);
          if (!cc) return err(`P&L account ${r.account_code} needs a cost centre of ${e.code}`);
          if (pc && cc.pc_code !== r.profit_centre) return err(`cost centre ${r.cost_centre} belongs to profit centre ${cc.pc_code}`);
        } else if (r.cost_centre) return err(`balance sheet account ${r.account_code} takes no cost centre`);
        if (place && pc) lines.push({ account_id: a.account_id, dc: isNegative(amt) ? 'C' : 'D', amount: absAmount(amt), bplace: place.bplace_id, pc: pc.pc_id, cc: cc?.cc_id ?? null, text: r.text || null, net: toPaise(amt) });
      } else {
        const role = (r.role || '').toLowerCase();
        if (!['customer', 'vendor'].includes(role)) return err(`role must be customer or vendor, not "${r.role}"`);
        const bp = bps.get(`${r.bp_code}|${role}`) as any;
        if (!bp) return err(`partner ${r.bp_code} is not set up as ${role} in ${e.code}`);
        const amt = parseAmount(r.amount ?? '');
        if (amt === null) return err(`amount "${r.amount}" is not an amount`);
        if (amt === '0.00') return err('amount is zero; leave the row out');
        if (!/^\d{4}-\d{2}-\d{2}$/.test(r.due_date || '') || isNaN(Date.parse(r.due_date))) return err(`due_date "${r.due_date}" must be YYYY-MM-DD`);
        if (r.document_date && (!/^\d{4}-\d{2}-\d{2}$/.test(r.document_date) || isNaN(Date.parse(r.document_date)))) return err(`document_date "${r.document_date}" must be YYYY-MM-DD`);
        if (!r.reference) return err('reference (the original document number) is required');
        // customer outstanding = debit; vendor outstanding = credit; negatives are advances
        const positiveSide = role === 'customer' ? 'D' : 'C';
        const dc = isNegative(amt) ? (positiveSide === 'D' ? 'C' : 'D') : positiveSide;
        const signed = dc === 'D' ? toPaise(absAmount(amt)) : -toPaise(absAmount(amt));
        const text = [r.reference, r.document_date && `dated ${r.document_date}`, r.text].filter(Boolean).join(' · ').slice(0, 200);
        if (place && pc) lines.push({ account_id: bp.recon_account, dc, amount: absAmount(amt), bplace: place.bplace_id, pc: pc.pc_id, cc: null,
          bp: bp.bp_id, role, due: r.due_date, text, net: signed });
      }
    });
    if (errors.length) throw new RowErrors(errors.slice(0, 200));
    if (lines.length > 30000) throw new RowErrors([{ row: 0, message: 'split files above 30,000 rows' }]);

    // Clearing lines: one per business place and profit centre, so every dimension nets
    const groups = new Map<string, bigint>();
    for (const l of lines) groups.set(`${l.bplace}|${l.pc}`, (groups.get(`${l.bplace}|${l.pc}`) ?? 0n) + l.net);
    for (const [key, net] of groups) {
      if (net === 0n) continue;
      const [bplace, pc] = key.split('|');
      lines.push({ account_id: clearing.account_id, dc: net > 0n ? 'C' : 'D', amount: fromPaise(net > 0n ? net : -net), bplace, pc, cc: null, text: 'Opening balance clearing' });
    }

    const label = kind === 'gl' ? 'GL balances' : 'Open items';
    const h = (await c.query(
      `INSERT INTO journal_header (tenant_id, le_id, doc_type, doc_date, posting_date, doc_currency, header_text, reference, created_by)
       VALUES (current_tenant(), $1, 'OB', $2, $2, 'INR', $3, $4, current_app_user()) RETURNING doc_id`,
      [e.le_id, e.cutover_date, `${label} from ${fileName}`.slice(0, 500), kind === 'gl' ? 'OB-GL' : 'OB-OI'])).rows[0];
    let no = 0;
    for (const l of lines) {
      no += 1;
      await c.query(
        `INSERT INTO journal_line (tenant_id, doc_id, line_no, le_id, account_id, dc, amount_doc, bplace_id, pc_id, cc_id, bp_id, bp_role, due_date, line_text)
         VALUES (current_tenant(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
        [h.doc_id, no, e.le_id, l.account_id, l.dc, l.amount, l.bplace, l.pc, l.cc, l.bp ?? null, l.role ?? null, l.due ?? null, l.text]);
    }
    // the source file stays with the document as evidence
    const bytes = Buffer.from(csv, 'utf8');
    await c.query(
      `INSERT INTO journal_evidence (tenant_id, doc_id, file_name, content_type, size_bytes, sha256, content, note, uploaded_by)
       VALUES (current_tenant(), $1, $2, 'text/csv', $3, sha256($4), $4, 'Source file of the opening balance load', current_app_user())`,
      [h.doc_id, fileName.slice(0, 200), bytes.length, bytes]);
    await c.query('SELECT submit_journal($1)', [h.doc_id]);   // validates and stages
    return { kind, docId: h.doc_id, rows: rows.length, lines: lines.length };
  }
}
