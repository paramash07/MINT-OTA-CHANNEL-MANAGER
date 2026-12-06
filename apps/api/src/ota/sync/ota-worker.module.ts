import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AuditModule } from '../../audit/audit.module';
import { validateEnv } from '../../config/env.validation';
import { PrismaModule } from '../../prisma/prisma.module';
import { QueueModule } from '../../queue/queue.module';
import { NoNetworkHttpTransport } from '../adapters/core/http-transport';
import { OtaModule } from '../ota.module';
import { OTA_HTTP_TRANSPORT, OtaSyncProcessorService } from './ota-sync-processor.service';
import { OtaSyncReaperService } from './ota-sync-reaper.service';
import { OtaSyncRelayService } from './ota-sync-relay.service';
import { OtaSyncWorkerService } from './ota-sync-worker.service';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['.env', '../../.env'],
      validate: validateEnv,
    }),
    PrismaModule,
    AuditModule,
    OtaModule,
    QueueModule,
  ],
  providers: [
    { provide: OTA_HTTP_TRANSPORT, useClass: NoNetworkHttpTransport },
    OtaSyncProcessorService,
    OtaSyncRelayService,
    OtaSyncReaperService,
    OtaSyncWorkerService,
  ],
  exports: [OtaSyncProcessorService, OtaSyncRelayService, OtaSyncReaperService],
})
export class OtaWorkerModule {}
