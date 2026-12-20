import { Body, Controller, Get, Param, Post, Put, Query, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { AuthGuard, Ctx } from './context';
import { Db, RequestContext } from './db';

/**
 * Master-data governance (decisions of 20 Dec 2026):
 *  - change requests: the ERP MDM Manager requests a deletion with a reason, the ERP Controller approves or rejects it
 *  - record-type register: each record type, its actions and the authority each needs (added incrementally)
 *  - change history of any master record: who changed what, when, from what to what, why, under which request
 *  - retention periods by statute
 */
const NoteIn = z.object({ note: z.string().trim().max(400).optional().nullable() });
const RequestIn = z.object({
  recordType: z.string().min(2).max(40), code: z.string().min(1).max(20), action: z.literal('delete'),
  reason: z.string().trim().min(5, 'give a reason (at least 5 characters)').max(400),
});
const PolicyIn = z.object({
  allowed: z.boolean().optional(), authority: z.enum(['single', 'second_person']).optional(), note: z.string().max(300).optional().nullable(),
});

@Controller('mdm')
@UseGuards(AuthGuard)
export class MdmController {
  constructor(private readonly db: Db) {}

  @Get('requests')
  requests(@Ctx() ctx: RequestContext, @Query('status') status?: string) {
    return this.db.withContext(ctx, async (c) => (await c.query(
      `SELECT r.request_id AS id, r.request_no::int AS no, r.record_type, t.name AS record_type_name, r.record_code, r.action, r.reason,
              r.impact, r.status, r.requested_at, ru.display_name AS requested_by, r.requested_by = current_app_user() AS mine,
              r.decided_at, du.display_name AS decided_by, r.decision_note, r.error
         FROM md_change_request r JOIN md_record_type t ON t.code = r.record_type
         LEFT JOIN app_user ru ON ru.user_id = r.requested_by LEFT JOIN app_user du ON du.user_id = r.decided_by
        WHERE ($1::text IS NULL OR r.status = $1)
        ORDER BY (r.status = 'pending') DESC, r.request_no DESC LIMIT 200`, [status || null])).rows);
  }

  @Post('requests')
  raise(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    const r = RequestIn.parse(body);
    return this.db.withContext(ctx, async (c) =>
      (await c.query(`SELECT request_id AS id, request_no::int AS no, status FROM request_md_change($1, $2, $3, $4)`,
        [r.recordType, r.code, r.action, r.reason])).rows[0]);
  }

  @Post('requests/:id/approve')
  approve(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: unknown) {
    const { note } = NoteIn.parse(body ?? {});
    return this.decide(ctx, id, true, note ?? null);
  }

  @Post('requests/:id/reject')
  reject(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: unknown) {
    const { note } = NoteIn.parse(body ?? {});
    return this.decide(ctx, id, false, note ?? null);
  }

  @Post('requests/:id/cancel')
  cancel(@Ctx() ctx: RequestContext, @Param('id') id: string) {
    return this.db.withContext(ctx, async (c) =>
      (await c.query(`SELECT request_no::int AS no, status FROM cancel_md_change($1)`, [id])).rows[0]);
  }

  private decide(ctx: RequestContext, id: string, approve: boolean, note: string | null) {
    return this.db.withContext(ctx, async (c) =>
      (await c.query(`SELECT request_no::int AS no, record_type, record_code, status, error FROM decide_md_change($1, $2, $3)`,
        [id, approve, note])).rows[0]);
  }

  /** The record-type register with its actions and authorities. */
  @Get('policies')
  policies(@Ctx() ctx: RequestContext) {
    return this.db.withContext(ctx, async (c) => ({
      recordTypes: (await c.query(`SELECT code, name, description FROM md_record_type ORDER BY sort_order`)).rows,
      policies: (await c.query(
        `SELECT p.record_type, p.action, p.allowed, p.authority, p.perm, pp.description AS perm_name, p.approve_perm, ap.description AS approve_name, p.note
           FROM md_action_policy p JOIN md_record_type t ON t.code = p.record_type
           JOIN permission pp ON pp.code = p.perm LEFT JOIN permission ap ON ap.code = p.approve_perm
          ORDER BY t.sort_order, array_position(ARRAY['create','edit','deactivate','activate','delete'], p.action)`)).rows,
      canChange: (await c.query(`SELECT user_can_any_le(current_app_user(), 'master.approve') AS ok`)).rows[0].ok,
    }));
  }

  @Put('policies/:recordType/:action')
  setPolicy(@Ctx() ctx: RequestContext, @Param('recordType') recordType: string, @Param('action') action: string, @Body() body: unknown) {
    const p = PolicyIn.parse(body);
    return this.db.withContext(ctx, async (c) => (await c.query(
      `UPDATE md_action_policy SET allowed = coalesce($3, allowed), authority = coalesce($4, authority),
              perm = CASE coalesce($4, authority) WHEN 'second_person' THEN 'master.request' ELSE 'master.manage' END,
              approve_perm = CASE coalesce($4, authority) WHEN 'second_person' THEN 'master.approve' END,
              note = coalesce($5, note)
        WHERE record_type = $1 AND action = $2 RETURNING record_type, action, allowed, authority`,
      [recordType, action, p.allowed ?? null, p.authority ?? null, p.note ?? null])).rows[0]);
  }

  /** Change history of one master record. */
  @Get('history/:object/:code')
  history(@Ctx() ctx: RequestContext, @Param('object') object: string, @Param('code') code: string) {
    return this.db.withContext(ctx, async (c) => (await c.query(
      `SELECT seq::int, at, action, by_user, field, old_value, new_value, reason, request_no::int, client_ip FROM md_history($1, $2) LIMIT 500`,
      [object, code])).rows);
  }

  @Get('retention')
  retention(@Ctx() ctx: RequestContext) {
    return this.db.withContext(ctx, async (c) => ({
      rules: (await c.query(`SELECT code, statute, records, period, years, note FROM retention_rule ORDER BY years DESC, code`)).rows,
      governing: (await c.query(`SELECT years_after_year_end, governed_by FROM v_retention`)).rows[0],
    }));
  }
}
