import { DynamicModule, Module, Type } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import type { PrismaClient } from '@prisma/client';
import type { OtaWebhookPayloadEncryptionService } from '../../ota-webhook-payload-encryption.service';
import { getIsolatedPrismaClient } from './inbound-prisma-client';
import { InboundWorkerConfig } from './inbound-worker.config';

@Module({})
class SyntheticInboundWorkerModule {
  static register(
    config: InboundWorkerConfig, prisma: PrismaClient, Client: typeof PrismaClient,
    SnapshotVerifier: Type<OtaWebhookPayloadEncryptionService>,
  ): DynamicModule {
    const settings = new Map([
      ['OTA_WEBHOOK_PAYLOAD_KEY_VERSION', config.keyVersion],
      ['OTA_WEBHOOK_PAYLOAD_KEYS_JSON', config.keysJson],
    ]);
    return {
      module: SyntheticInboundWorkerModule,
      providers: [
        { provide: ConfigService, useValue: { get: (key: string, fallback?: string) => settings.get(key) ?? fallback } },
        { provide: Client, useValue: prisma },
        SnapshotVerifier,
      ],
    };
  }
}

export async function verifySyntheticInboundStartup(config: InboundWorkerConfig, prisma: PrismaClient): Promise<void> {
  const Client = getIsolatedPrismaClient();
  // The snapshot schema imports Prisma enums. Load it only after the isolated client exists.
  const { OtaWebhookPayloadEncryptionService } = await import('../../ota-webhook-payload-encryption.service');
  const app = await NestFactory.createApplicationContext(
    SyntheticInboundWorkerModule.register(config, prisma, Client, OtaWebhookPayloadEncryptionService),
    { logger: false, abortOnError: false },
  );
  await app.close();
}
