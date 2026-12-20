import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { Pool, PoolClient } from 'pg';

export interface RequestContext {
  tenantId: string;
  userId: string;
  requestId: string;
  clientIp?: string;
  changeReason?: string;
}

/**
 * Every request runs in its own transaction with the tenant and user set as
 * transaction-local settings. Row-level security and the posting functions in
 * the database read them, so isolation does not depend on application code.
 */
@Injectable()
export class Db implements OnModuleDestroy {
  readonly pool = new Pool({
    connectionString: process.env.DATABASE_URL ?? 'postgres://erp_app@localhost:5432/erp',
    max: Number(process.env.DB_POOL_MAX ?? 10),
  });

  constructor() {
    // An idle connection dropped by the server (restart, failover, network) must not take the API down;
    // the pool discards that client and opens a fresh one on the next request.
    this.pool.on('error', (err) => {
      // eslint-disable-next-line no-console
      console.error(`[db] idle connection lost: ${err.message}`);
    });
  }

  async withContext<T>(ctx: RequestContext, fn: (c: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `SELECT set_config('search_path', 'erp, public', true),
                set_config('app.tenant_id', $1, true),
                set_config('app.user_id', $2, true),
                set_config('app.request_id', $3, true),
                set_config('app.client_ip', $4, true),
                set_config('erp.change_reason', $5, true),
                set_config('erp.md_requested', '', true)`,
        [ctx.tenantId, ctx.userId, ctx.requestId, ctx.clientIp ?? '', ctx.changeReason ?? ''],
      );
      let result: any = await fn(client);
      // a save whose sensitive fields went for approval says so (see migration 0020)
      const asked = (await client.query(`SELECT current_setting('erp.md_requested', true) AS v`)).rows[0]?.v;
      if (asked && result && typeof result === 'object' && !Array.isArray(result)) {
        const approvalRequested = String(asked).split(',').map((x) => { const [no, action, ...what] = x.split(':'); return { no: Number(no), action, fields: what.join(':') }; });
        result = { ...result, approvalRequested };
      } else if (asked && (result === undefined || result === null)) {
        const approvalRequested = String(asked).split(',').map((x) => { const [no, action, ...what] = x.split(':'); return { no: Number(no), action, fields: what.join(':') }; });
        result = { approvalRequested };
      }
      await client.query('COMMIT');
      return result;
    } catch (e) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally {
      client.release();
    }
  }

  async onModuleDestroy() {
    await this.pool.end();
  }
}
