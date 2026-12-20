import { Body, Controller, Delete, Get, Param, ParseIntPipe, Post, Query, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { AuthGuard, Ctx } from './context';
import { Db, RequestContext } from './db';

const ACCOUNT_TYPES = ['+', 'A', 'D', 'K', 'M', 'S'] as const;
const PeriodIn = z.object({
  roleGroup: z.enum(['operations', 'finance', 'close']),
  open: z.boolean(),
  reason: z.string().max(500).optional(),
  accountType: z.enum(ACCOUNT_TYPES).default('+'),
});

@Controller()
@UseGuards(AuthGuard)
export class LedgerController {
  constructor(private readonly db: Db) {}

  @Get('legal-entities')
  legalEntities(@Ctx() ctx: RequestContext) {
    return this.db.withContext(ctx, async (c) => (await c.query(
      `SELECT code, name, pan, registration_no, local_currency, independent_rollout, cutover_date, migration_locked, jv_threshold_inr
         FROM legal_entity ORDER BY code`)).rows);
  }

  @Get('accounts')
  accounts(@Ctx() ctx: RequestContext, @Query('le') le?: string) {
    return this.db.withContext(ctx, async (c) => (await c.query(
      `SELECT a.code, a.name, a.acct_type, a.is_pnl, x.recon, x.open_item_mgmt, x.posting_blocked
         FROM gl_account a JOIN gl_account_le x ON x.account_id = a.account_id
         JOIN legal_entity e ON e.le_id = x.le_id
        WHERE ($1::text IS NULL OR e.code = $1) ORDER BY a.code`, [le ?? null])).rows);
  }

  @Get('periods/:le/:fy')
  periods(@Ctx() ctx: RequestContext, @Param('le') le: string, @Param('fy', ParseIntPipe) fy: number) {
    return this.db.withContext(ctx, async (c) => (await c.query(
      `SELECT p.period, p.kind, p.start_date, p.end_date,
              jsonb_object_agg(s.role_group, s.is_open) FILTER (WHERE s.account_type = '+') AS open,
              coalesce((SELECT jsonb_object_agg(g.role_group, g.types) FROM (
                 SELECT x.role_group, jsonb_object_agg(x.account_type, x.is_open) AS types FROM period_status x
                  WHERE x.le_id = p.le_id AND x.fiscal_year = p.fiscal_year AND x.period = p.period AND x.account_type <> '+'
                  GROUP BY x.role_group) g), '{}'::jsonb) AS entries
         FROM fiscal_period p JOIN legal_entity e ON e.le_id = p.le_id
         JOIN period_status s ON s.le_id = p.le_id AND s.fiscal_year = p.fiscal_year AND s.period = p.period
        WHERE e.code = $1 AND p.fiscal_year = $2
        GROUP BY p.le_id, p.fiscal_year, p.period, p.kind, p.start_date, p.end_date ORDER BY p.period`, [le, fy])).rows);
  }

  @Post('periods/:le/:fy/:period')
  setPeriod(@Ctx() ctx: RequestContext, @Param('le') le: string, @Param('fy', ParseIntPipe) fy: number,
            @Param('period', ParseIntPipe) period: number, @Body() body: unknown) {
    const p = PeriodIn.parse(body);
    return this.db.withContext(ctx, async (c) => {
      await c.query(
        `SELECT set_period((SELECT le_id FROM legal_entity WHERE code = $1), $2::smallint, $3::smallint,
                           $4::posting_role_group, $5, $6, $7::period_account_type)`,
        [le, fy, period, p.roleGroup, p.open, p.reason ?? null, p.accountType]);
      return { le, fiscalYear: fy, period, roleGroup: p.roleGroup, accountType: p.accountType, open: p.open };
    });
  }

  /** Remove an account-type entry; that account type then follows '+' again. */
  @Delete('periods/:le/:fy/:period/:roleGroup/:accountType')
  clearEntry(@Ctx() ctx: RequestContext, @Param('le') le: string, @Param('fy', ParseIntPipe) fy: number,
             @Param('period', ParseIntPipe) period: number, @Param('roleGroup') roleGroup: string, @Param('accountType') accountType: string) {
    const g = PeriodIn.shape.roleGroup.parse(roleGroup);
    const t = z.enum(ACCOUNT_TYPES).parse(accountType);
    return this.db.withContext(ctx, async (c) => {
      await c.query(
        `SELECT clear_period_entry((SELECT le_id FROM legal_entity WHERE code = $1), $2::smallint, $3::smallint,
                                   $4::posting_role_group, $5::period_account_type)`, [le, fy, period, g, t]);
      return { le, fiscalYear: fy, period, roleGroup: g, accountType: t, cleared: true };
    });
  }

  /** Trial balance per LE and fiscal year, INR and group currency. */
  @Get('reports/trial-balance')
  trialBalance(@Ctx() ctx: RequestContext, @Query('le') le: string, @Query('fy', ParseIntPipe) fy: number) {
    return this.db.withContext(ctx, async (c) => {
      const rows = (await c.query(
        `SELECT t.account_code, t.account_name, t.acct_type, t.debit_inr, t.credit_inr, t.balance_inr, t.balance_group
           FROM v_trial_balance t JOIN legal_entity e ON e.le_id = t.le_id
          WHERE e.code = $1 AND t.fiscal_year = $2 ORDER BY t.account_code`, [le, fy])).rows;
      const totals = (await c.query(
        `SELECT coalesce(sum(t.debit_inr),0) AS debit_inr, coalesce(sum(t.credit_inr),0) AS credit_inr,
                coalesce(sum(t.balance_inr),0) AS balance_inr, coalesce(sum(t.balance_group),0) AS balance_group
           FROM v_trial_balance t JOIN legal_entity e ON e.le_id = t.le_id
          WHERE e.code = $1 AND t.fiscal_year = $2`, [le, fy])).rows[0];
      return { le, fiscalYear: fy, rows, totals };
    });
  }

  /** Business partner ledger (FBL1N / FBL5N equivalent). */
  @Get('reports/bp-ledger')
  bpLedger(@Ctx() ctx: RequestContext, @Query('le') le: string, @Query('bp') bp: string) {
    return this.db.withContext(ctx, async (c) => (await c.query(
      `SELECT v.bp_code, v.bp_name, v.bp_role, v.doc_number, v.posting_date, v.due_date, v.dc, v.amount_local, v.running_inr
         FROM v_bp_ledger v JOIN legal_entity e ON e.le_id = v.le_id
        WHERE e.code = $1 AND v.bp_code = $2 ORDER BY v.posting_date, v.doc_number`, [le, bp])).rows);
  }

  /** Audit chain check for the caller's tenant. */
  @Get('audit/verify')
  verifyAudit(@Ctx() ctx: RequestContext) {
    return this.db.withContext(ctx, async (c) => {
      const r = (await c.query(
        `SELECT verify_audit_chain(current_tenant()) AS broken_at,
                (SELECT count(*) FROM audit_event) AS events`)).rows[0];
      return { intact: r.broken_at === null, brokenAt: r.broken_at, events: Number(r.events) };
    });
  }
}
