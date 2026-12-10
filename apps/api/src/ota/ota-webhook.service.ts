import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { OtaWebhookEventType, Prisma } from '@prisma/client';
import { z } from 'zod';
import { PrismaService } from '../prisma/prisma.service';
import { WebhookRequest } from './adapters/core/normalized-types';
import { WebhookIngestCapability } from './adapters/core/ota-channel-adapter';
import { OtaAdapterError } from './adapters/core/ota-adapter-error';
import { OtaAdapterRegistry } from './adapters/ota-adapter-registry';
import { OtaAccountScope, OtaCredentialAccessService, OtaCredentialRevision } from './ota-credential-access.service';

const reservationTypes = {
  NEW: OtaWebhookEventType.RESERVATION_NEW,
  MODIFY: OtaWebhookEventType.RESERVATION_MODIFY,
  CANCEL: OtaWebhookEventType.RESERVATION_CANCEL,
};

const webhookEvent = z.object({
  externalPropertyId: z.string().min(1).max(150).refine((id) => !id.includes('\0')),
  externalEventId: z.string().min(1).max(500).nullable(),
  eventType: z.enum(['NEW', 'MODIFY', 'CANCEL']),
});

export class OtaWebhookError extends Error {
  constructor(readonly status: number, readonly code: string) {
    super(code);
  }
}

function rejected(): OtaWebhookError {
  return new OtaWebhookError(401, 'OTA_WEBHOOK_UNAUTHORIZED');
}

function digest(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

@Injectable()
export class OtaWebhookService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: OtaAdapterRegistry,
    private readonly credentials: OtaCredentialAccessService,
  ) {}

  async ingest(accountId: string, request: WebhookRequest): Promise<void> {
    // This first query uses the public locator. All subsequent queries use the stored scope.
    const account = await this.prisma.otaChannelAccount.findUnique({
      where: { id: accountId },
      select: {
        tenantId: true,
        propertyId: true,
        providerId: true,
        status: true,
        credentialNonce: true,
        credentialKeyVersion: true,
        credentialsRevokedAt: true,
        tenant: { select: { status: true } },
        property: { select: { isActive: true } },
        provider: { select: { code: true, isActive: true } },
      },
    });
    if (
      !account || account.status !== 'CONNECTED' || account.tenant.status === 'SUSPENDED' ||
      !account.property.isActive || !account.provider.isActive || account.credentialsRevokedAt ||
      !account.credentialNonce || account.credentialKeyVersion === null
    ) {
      throw rejected();
    }

    let capability: WebhookIngestCapability;
    let adapterId: string;
    try {
      const adapter = this.registry.resolve(account.provider.code);
      capability = this.registry.requireCapability(adapter, 'webhookIngest');
      adapterId = adapter.descriptor.adapterId;
    } catch {
      throw rejected();
    }

    const scope = { tenantId: account.tenantId, propertyId: account.propertyId, accountId };
    const revision = { credentialNonce: account.credentialNonce, credentialKeyVersion: account.credentialKeyVersion };
    const payloadHash = digest(request.rawBody);
    const credentials = await this.credentials.openCredentials(scope, revision).catch((error: unknown) => {
      if (error instanceof OtaAdapterError) throw rejected();
      throw error;
    });
    try {
      const verified = await capability.verifyWebhook({ ...request, rawBody: Buffer.from(request.rawBody) }, credentials);
      if (verified !== true) throw rejected();
    } catch {
      throw rejected();
    } finally {
      credentials.dispose();
    }

    const event = await this.parseEvent(capability, request);
    // Hash opaque IDs before storage. In the absence of an event ID, exact-byte redelivery is the only deduplication signal.
    const externalEventId = event.externalEventId === null
      ? 'webhook:body:' + digest(JSON.stringify([adapterId, payloadHash]))
      : 'webhook:event:' + digest(JSON.stringify([adapterId, event.externalEventId]));

    await this.persist(scope, account.providerId, revision, event, externalEventId, payloadHash);
  }

  private async parseEvent(capability: WebhookIngestCapability, request: WebhookRequest) {
    try {
      return webhookEvent.parse(await capability.parseWebhook(request));
    } catch {
      throw new OtaWebhookError(400, 'OTA_WEBHOOK_INVALID_EVENT');
    }
  }

  private async persist(
    scope: OtaAccountScope,
    providerId: string,
    revision: OtaCredentialRevision,
    event: z.infer<typeof webhookEvent>,
    externalEventId: string,
    payloadHash: string,
  ): Promise<void> {
    const { tenantId, propertyId, accountId } = scope;
    await this.prisma.$transaction(async (tx) => {
      // Serialize writers for this account. Hold the eligibility and mapping rows
      // through commit so concurrent credential or mapping edits cannot race the insert.
      const eligible = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
        SELECT a."id"
        FROM "ota_channel_accounts" a
        JOIN "tenants" t ON t."id" = a."tenantId"
        JOIN "properties" p ON p."tenantId" = a."tenantId" AND p."id" = a."propertyId"
        JOIN "ota_providers" v ON v."id" = a."providerId"
        JOIN "ota_property_mappings" m
          ON m."tenantId" = a."tenantId" AND m."accountId" = a."id" AND m."propertyId" = a."propertyId"
        WHERE a."id" = ${accountId}::uuid AND a."tenantId" = ${tenantId}::uuid AND a."propertyId" = ${propertyId}::uuid
          AND a."providerId" = ${providerId}::uuid AND v."isActive"
          AND a."status" = 'CONNECTED' AND t."status" <> 'SUSPENDED' AND p."isActive"
          AND a."credentialsRevokedAt" IS NULL
          AND a."encryptedCredentials" IS NOT NULL AND a."credentialAuthTag" IS NOT NULL
          AND a."credentialNonce" = ${revision.credentialNonce}
          AND a."credentialKeyVersion" = ${revision.credentialKeyVersion}
          AND m."status" = 'ACTIVE' AND m."externalPropertyId" = ${event.externalPropertyId}
        FOR UPDATE OF a FOR SHARE OF t, p, v, m
      `);
      if (eligible.length !== 1) throw rejected();

      const identity = { tenantId, accountId, externalEventId };
      const prior = await tx.otaWebhookEvent.findUnique({
        where: { tenantId_accountId_externalEventId: identity, propertyId },
        select: { payloadHash: true },
      });
      if (prior) {
        if (prior.payloadHash !== payloadHash) throw new OtaWebhookError(409, 'OTA_WEBHOOK_EVENT_CONFLICT');
        return;
      }

      const saved = await tx.otaWebhookEvent.create({
        data: {
          ...identity,
          propertyId,
          eventType: reservationTypes[event.eventType],
          payloadHash,
          signatureValid: true,
          status: 'QUEUED',
        },
        select: { id: true },
      });
      await tx.otaSyncJob.create({
        data: {
          tenantId,
          propertyId,
          accountId,
          direction: 'INBOUND',
          entityType: 'RESERVATION',
          entityId: saved.id,
          idempotencyKey: 'ota-webhook:' + digest(JSON.stringify([accountId, externalEventId])),
          payloadHash,
        },
      });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  }
}
