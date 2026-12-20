import { parse } from 'pg-connection-string';

/**
 * ERP-23: developer sign-in (AUTH_MODE=dev) trusts X-Tenant-Id / X-User-Id headers, so anyone who can reach
 * the API could act as any user. It is allowed only on a developer's own machine:
 *   - ERP_LOCAL_DEV=1 is set explicitly (the local start scripts and the test runner set it),
 *   - NODE_ENV is not 'production',
 *   - the database is on this machine (localhost, 127.0.0.1, ::1 or a local socket).
 * Otherwise the API refuses to start.
 */
const LOCAL_HOSTS = new Set(['', 'localhost', '127.0.0.1', '::1', '[::1]']);

export function databaseIsLocal(url: string | undefined): boolean {
  if (!url) return true; // pg falls back to PGHOST, which is checked separately
  let host: string;
  try { host = parse(url).host ?? ''; } catch { return false; }
  return isLocalHost(host);
}

const isLocalHost = (h: string) => LOCAL_HOSTS.has(h.toLowerCase()) || h.startsWith('/');

export function devAuthRefusal(env: NodeJS.ProcessEnv = process.env): string | null {
  if ((env.AUTH_MODE ?? 'session') !== 'dev') return null;
  if (env.ERP_LOCAL_DEV !== '1') return 'AUTH_MODE=dev needs ERP_LOCAL_DEV=1 (developer machines only)';
  if (env.NODE_ENV === 'production') return 'AUTH_MODE=dev is not allowed when NODE_ENV=production';
  if (!databaseIsLocal(env.DATABASE_URL)) return 'AUTH_MODE=dev is allowed only with a database on this machine';
  const pgHost = env.PGHOST ?? '';
  if (!env.DATABASE_URL && pgHost && !isLocalHost(pgHost)) {
    return 'AUTH_MODE=dev is allowed only with a database on this machine';
  }
  return null;
}

export function assertAuthModeSafe(env: NodeJS.ProcessEnv = process.env): void {
  const why = devAuthRefusal(env);
  if (why) throw new Error(`ERP-AUTH-090: refusing to start. ${why}. Use AUTH_MODE=session.`);
}
