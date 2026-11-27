import { Module, type DynamicModule } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AuditController } from './audit/audit.controller';
import { AuditService } from './audit/audit.service';
import { TOTP_CLOCK, type Clock } from './auth/auth-context';
import { AuthController, MeController } from './auth/auth.controller';
import { AuthGuard } from './auth/auth.guard';
import { AuthService } from './auth/auth.service';
import { TokenService } from './auth/token.service';
import { APP_CONFIG, type AppConfig } from './config';
import { Db } from './db/db.service';
import { HealthController } from './health.controller';
import { MembersController, RolesController } from './members/members.controller';
import { MembersService } from './members/members.service';
import { OutboxService } from './outbox/outbox.service';

export interface AppOverrides {
  totpClock?: Clock;
}

@Module({})
export class AppModule {
  static register(config: AppConfig, overrides: AppOverrides = {}): DynamicModule {
    return {
      module: AppModule,
      global: true,
      controllers: [HealthController, AuthController, MeController, MembersController, RolesController, AuditController],
      providers: [
        { provide: APP_CONFIG, useValue: config },
        { provide: TOTP_CLOCK, useValue: overrides.totpClock ?? Date.now },
        Db,
        TokenService,
        AuthService,
        AuditService,
        OutboxService,
        MembersService,
        { provide: APP_GUARD, useClass: AuthGuard },
      ],
      exports: [Db, AuditService, OutboxService, APP_CONFIG],
    };
  }
}
