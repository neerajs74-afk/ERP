import 'reflect-metadata';
import { Controller, Get, INestApplication, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { types } from 'pg';
import { Db } from './db';
import { assertAuthModeSafe } from './devguard';
import { mailerFromEnv } from './mail';
import { AdminController } from './admin.controller';
import { MigrationController } from './migration.controller';
import { OrgController } from './org.controller';
import { MdmController } from './mdm.controller';
import { OrgAdminController } from './org-admin.controller';
import { MaterialsController } from './materials.controller';
import { ErrorFilter } from './errors';
import { JournalsController } from './journals.controller';
import { LedgerController } from './ledger.controller';
import { DevController, SessionController } from './session.controller';
import { AdminUsersController, AuthController } from './auth/auth.controller';

// DATE columns come back as 'YYYY-MM-DD' strings, never JS Dates (no time-zone shifts).
types.setTypeParser(1082, (v) => v);

@Controller('health')
class HealthController {
  constructor(private readonly db: Db) {}
  @Get()
  async health() {
    await this.db.pool.query('SELECT 1');
    return { status: 'ok' };
  }
}

@Module({
  controllers: [HealthController, AuthController, AdminUsersController, AdminController, MigrationController, SessionController, DevController, LedgerController, JournalsController, OrgController, OrgAdminController, MaterialsController, MdmController],
  providers: [Db, { provide: 'MAILER', useFactory: mailerFromEnv }],
})
export class AppModule {}

export async function createApp(): Promise<INestApplication> {
  assertAuthModeSafe();
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { logger: ['error', 'warn'], bodyParser: false });
  // evidence files arrive base64-encoded in JSON (10 MB file ≈ 13.4 MB encoded)
  app.useBodyParser('json', { limit: '15mb' });
  app.useGlobalFilters(new ErrorFilter());
  app.setGlobalPrefix('api/v1', { exclude: ['health'] });
  return app;
}
