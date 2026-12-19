import 'reflect-metadata';
import { Controller, Get, INestApplication, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { types } from 'pg';
import { Db } from './db';
import { mailerFromEnv } from './mail';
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
  controllers: [HealthController, AuthController, AdminUsersController, SessionController, DevController, LedgerController, JournalsController],
  providers: [Db, { provide: 'MAILER', useFactory: mailerFromEnv }],
})
export class AppModule {}

export async function createApp(): Promise<INestApplication> {
  const app = await NestFactory.create(AppModule, { logger: ['error', 'warn'] });
  app.useGlobalFilters(new ErrorFilter());
  app.setGlobalPrefix('api/v1', { exclude: ['health'] });
  return app;
}
