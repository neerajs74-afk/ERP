import { readdirSync } from 'fs';
import { join } from 'path';

/** Every migration in order, then the synthetic seed: paths relative to db/. New migrations are picked up automatically. */
export function dbFiles(root: string, withSeed = true): string[] {
  const migrations = readdirSync(join(root, 'db', 'migrations')).filter((f) => f.endsWith('.sql')).sort()
    .map((f) => `migrations/${f}`);
  return withSeed ? [...migrations, 'seed/0001_synthetic_abg.sql'] : migrations;
}
