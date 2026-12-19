import { Body, Controller, Get, Param, Post, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { AuthGuard, Ctx } from './context';
import { Db, RequestContext } from './db';

const LegacyIn = z.object({
  rows: z.array(z.object({
    accountCode: z.string().min(1).max(10),
    balance: z.union([z.string(), z.number()]).transform(String).refine((v) => /^-?\d{1,17}(\.\d{1,2})?$/.test(v), 'amount, max 2 decimals'),
  })).min(1).max(20000),
});

/** Opening balances: legacy trial balance, exact-match comparison, lock (ERP-11 adds the upload templates). */
@Controller('migration')
@UseGuards(AuthGuard)
export class MigrationController {
  constructor(private readonly db: Db) {}

  @Get(':le/compare')
  compare(@Ctx() ctx: RequestContext, @Param('le') le: string) {
    return this.db.withContext(ctx, async (c) => {
      const e = (await c.query('SELECT le_id, migration_locked, cutover_date FROM legal_entity WHERE code = $1', [le])).rows[0];
      const rows = e ? (await c.query('SELECT * FROM migration_compare($1)', [e.le_id])).rows : [];
      const differing = rows.filter((r: any) => Number(r.difference) !== 0).length;
      return { le, locked: e?.migration_locked ?? false, cutoverDate: e?.cutover_date ?? null, rows, differing };
    });
  }

  /** Replace the legacy trial balance of an LE (debit positive, credit negative). */
  @Post(':le/legacy-tb')
  legacy(@Ctx() ctx: RequestContext, @Param('le') le: string, @Body() body: unknown) {
    const b = LegacyIn.parse(body);
    return this.db.withContext(ctx, async (c) => {
      const e = (await c.query(
        `SELECT le_id, migration_locked, user_can(current_app_user(), le_id, 'migration.manage') AS ok FROM legal_entity WHERE code = $1`, [le])).rows[0];
      if (!e) throw new Error(`ERP-REQ-002: Legal entity ${le} not found`);
      if (!e.ok) throw new Error('ERP-OB-002: migration.manage needed');
      if (e.migration_locked) throw new Error('ERP-OB-001: migration period is locked for this LE');
      const net = b.rows.reduce((p, r) => p + BigInt(Math.round(Number(r.balance) * 100)), 0n);
      if (net !== 0n) throw new Error(`ERP-OB-007: legacy trial balance does not net to zero (off by ${(Number(net) / 100).toFixed(2)})`);
      await c.query('DELETE FROM legacy_tb WHERE le_id = $1', [e.le_id]);
      for (const r of b.rows) {
        await c.query(`INSERT INTO legacy_tb (tenant_id, le_id, account_code, balance_inr, uploaded_by)
                       VALUES (current_tenant(), $1, $2, $3, current_app_user())`, [e.le_id, r.accountCode, r.balance]);
      }
      return { le, rows: b.rows.length };
    });
  }

  @Post(':le/lock')
  lock(@Ctx() ctx: RequestContext, @Param('le') le: string) {
    return this.db.withContext(ctx, async (c) => {
      await c.query('SELECT lock_migration((SELECT le_id FROM legal_entity WHERE code = $1))', [le]);
      return { le, locked: true };
    });
  }
}
