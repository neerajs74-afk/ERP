import { databaseIsLocal, devAuthRefusal } from '../src/devguard';

const base = { AUTH_MODE: 'dev', ERP_LOCAL_DEV: '1', NODE_ENV: 'development', DATABASE_URL: 'postgres://erp_app@localhost:5433/erp' };

describe('developer sign-in guard (ERP-23)', () => {
  it('allows dev mode on a local machine', () => {
    expect(devAuthRefusal(base)).toBeNull();
    expect(devAuthRefusal({ ...base, DATABASE_URL: 'postgres://erp_app@/erp?host=/tmp/pgt&port=5433' })).toBeNull();
    expect(devAuthRefusal({ ...base, DATABASE_URL: 'postgres://erp_app@127.0.0.1/erp' })).toBeNull();
  });
  it('never applies to session mode', () => {
    expect(devAuthRefusal({ AUTH_MODE: 'session', DATABASE_URL: 'postgres://x@db.example.com/erp' })).toBeNull();
    expect(devAuthRefusal({})).toBeNull();
  });
  it('refuses without the explicit local flag', () => {
    expect(devAuthRefusal({ ...base, ERP_LOCAL_DEV: undefined })).toMatch(/ERP_LOCAL_DEV/);
  });
  it('refuses in production', () => {
    expect(devAuthRefusal({ ...base, NODE_ENV: 'production' })).toMatch(/production/);
  });
  it('refuses with a remote database', () => {
    expect(devAuthRefusal({ ...base, DATABASE_URL: 'postgres://erp_app@db.example.com:5432/erp' })).toMatch(/this machine/);
    expect(devAuthRefusal({ ...base, DATABASE_URL: 'postgres://erp_app@/erp?host=10.0.0.5' })).toMatch(/this machine/);
    expect(devAuthRefusal({ ...base, DATABASE_URL: undefined, PGHOST: 'db.example.com' })).toMatch(/this machine/);
    expect(databaseIsLocal('not a url')).toBe(false);
  });
});
