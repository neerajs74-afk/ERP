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
  allowed: z.boolean(), authority: z.enum(['single', 'second_person']),
  reason: z.string().trim().min(5, 'give a reason for the change (at least 5 characters)').max(400),
});

@Controller('mdm')
@UseGuards(AuthGuard)
export class MdmController {
  constructor(private readonly db: Db) {}

  @Get('requests')
  requests(@Ctx() ctx: RequestContext, @Query('status') status?: string) {
    return this.db.withContext(ctx, async (c) => (await c.query(
      `SELECT r.request_id AS id, r.request_no::int AS no, r.record_type, t.name AS record_type_name, r.record_code, r.action, r.reason,
              r.impact, r.payload, md_payload_labels(r.record_type, r.payload) AS fields, r.resubmitted_at, r.status, r.requested_at, ru.display_name AS requested_by, r.requested_by = current_app_user() AS mine,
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
      provisional: (await c.query(`SELECT record_type, action, change_no::int AS no, to_allowed, to_authority FROM md_policy_change WHERE status = 'provisional'`)).rows,
      canChange: (await c.query(`SELECT user_can_any_le(current_app_user(), 'master.approve') AS ok`)).rows[0].ok,
    }));
  }

  /**
   * Propose a change to a record type's authority. It is provisional (the old setting stays in force) until its follow-up
   * actions are cleared: impacted users reviewed, roles split or merged, open requests finished.
   */
  @Put('policies/:recordType/:action')
  setPolicy(@Ctx() ctx: RequestContext, @Param('recordType') recordType: string, @Param('action') action: string, @Body() body: unknown) {
    const p = PolicyIn.parse(body);
    return this.db.withContext(ctx, async (c) => (await c.query(
      `SELECT change_id AS id, change_no::int AS no, status FROM propose_policy_change($1, $2, $3, $4, $5)`,
      [recordType, action, p.allowed, p.authority, p.reason])).rows[0]);
  }

  /** Authority changes with their follow-up actions (provisional first). */
  @Get('policy-changes')
  policyChanges(@Ctx() ctx: RequestContext) {
    return this.db.withContext(ctx, async (c) => {
      await c.query('SELECT refresh_policy_changes()');      // conditions may have been met since (roles given, requests decided)
      const changes = (await c.query(
        `SELECT pc.change_id AS id, pc.change_no::int AS no, pc.record_type, t.name AS record_type_name, pc.action,
                pc.from_allowed, pc.from_authority, pc.to_allowed, pc.to_authority, pc.reason, pc.status,
                pc.requested_at, ru.display_name AS requested_by, pc.closed_at, cu.display_name AS closed_by
           FROM md_policy_change pc JOIN md_record_type t ON t.code = pc.record_type
           LEFT JOIN app_user ru ON ru.user_id = pc.requested_by LEFT JOIN app_user cu ON cu.user_id = pc.closed_by
          ORDER BY (pc.status = 'provisional') DESC, pc.change_no DESC LIMIT 100`)).rows;
      const followups = (await c.query(
        `SELECT f.followup_id AS id, f.change_id, f.seq, f.kind, e.code AS le, u.display_name AS user_name, f.task, f.auto, f.cleared,
                f.cleared_at, cu.display_name AS cleared_by, f.note
           FROM md_followup f LEFT JOIN legal_entity e ON e.le_id = f.le_id LEFT JOIN app_user u ON u.user_id = f.user_id
           LEFT JOIN app_user cu ON cu.user_id = f.cleared_by
          WHERE f.change_id = ANY ($1::uuid[]) ORDER BY f.seq`, [changes.map((x: any) => x.id)])).rows;
      return changes.map((x: any) => ({ ...x, followups: followups.filter((f: any) => f.change_id === x.id) }));
    });
  }

  @Post('followups/:id/clear')
  clearFollowup(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: unknown) {
    const { note } = NoteIn.parse(body ?? {});
    return this.db.withContext(ctx, async (c) =>
      (await c.query(`SELECT change_no::int AS no, status FROM clear_followup($1, $2)`, [id, note ?? ''])).rows[0]);
  }

  @Post('policy-changes/:id/withdraw')
  withdraw(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: unknown) {
    const { note } = NoteIn.parse(body ?? {});
    return this.db.withContext(ctx, async (c) =>
      (await c.query(`SELECT change_no::int AS no, status FROM withdraw_policy_change($1, $2)`, [id, note ?? null])).rows[0]);
  }

  /** Which fields of each record type are sensitive (a change needs a second person where the edit authority says so). */
  @Get('fields')
  fields(@Ctx() ctx: RequestContext) {
    return this.db.withContext(ctx, async (c) => (await c.query(
      `SELECT f.record_type, f.field, f.label, f.sensitive FROM md_field_class f JOIN md_record_type t ON t.code = f.record_type
        ORDER BY t.sort_order, f.sort_order`)).rows);
  }

  /** Serial numbers that no longer exist, each with its deletion from the history. */
  @Get('serial-gaps')
  serialGaps(@Ctx() ctx: RequestContext) {
    return this.db.withContext(ctx, async (c) => (await c.query(
      `SELECT g.record_type, g.record_type_name, g.serial::int AS serial, g.code, g.deleted_at, g.deleted_by, g.reason, g.request_no::int AS request_no
         FROM v_md_serial_gaps g JOIN md_record_type t ON t.code = g.record_type ORDER BY t.sort_order, g.serial`)).rows);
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
