import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { Injectable } from '@nestjs/common';
import { OtaProviderCode, OtaWebhookEventType, Prisma } from '@prisma/client';
import { z } from 'zod';
import {
  NormalizedWebhookEvent, normalizedWebhookEventSchema, ParsedWebhookDelivery, WebhookPricingReview,
} from './adapters/core/normalized-webhook-event';
import { PrismaService } from '../prisma/prisma.service';
import { WebhookRequest } from './adapters/core/normalized-types';
import { WebhookIngestCapability } from './adapters/core/ota-channel-adapter';
import { OtaAdapterError } from './adapters/core/ota-adapter-error';
import { OtaAdapterRegistry } from './adapters/ota-adapter-registry';
import { OtaAccountScope, OtaCredentialAccessService, OtaCredentialRevision } from './ota-credential-access.service';
import { OtaWebhookPayloadEncryptionService } from './ota-webhook-payload-encryption.service';
import {
  PropertyMapping, readWebhookPropertyMapping, readWebhookMappingEvidence, lockWebhookMappingEvidence,
} from './ota-webhook-provenance';
import { WebhookSnapshotV2 } from './ota-webhook-snapshot';
import { lockScopedOtaAccount } from './ota-account-lock';

interface IngressAccount extends OtaAccountScope, OtaCredentialRevision {
  providerId: string;
  providerCode: OtaProviderCode;
  accountRevision: string;
  tenantRevision: string;
  propertyRevision: string;
  propertyCurrency: string;
  providerRevision: string;
}

interface IngressBaseline {
  account: IngressAccount;
  provider: WebhookSnapshotV2['provenance']['provider'];
  propertyBefore: PropertyMapping | undefined;
  capture?: { normalized: NormalizedWebhookEvent; rooms: WebhookSnapshotV2['provenance']['rooms'] } | { error: OtaWebhookError };
}


const reservationTypes = {
  NEW: OtaWebhookEventType.RESERVATION_NEW,
  MODIFY: OtaWebhookEventType.RESERVATION_MODIFY,
  CANCEL: OtaWebhookEventType.RESERVATION_CANCEL,
};

// Phase 8G.3 receipt keys were derived from opaque, untrimmed delivery IDs.
const receiptIdentitySchema = z.object({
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
    private readonly payloadEncryption: OtaWebhookPayloadEncryptionService,
  ) {}

  async ingest(accountId: string, request: WebhookRequest): Promise<void> {
    try {
      await this.captureAndPersist(accountId, request);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError &&
          (['P2024', 'P2028', 'P2034'].includes(error.code) ||
           (error.code === 'P2010' && ['55P03', '40P01', '40001', '57014'].includes(String(error.meta?.code))))) {
        throw new OtaWebhookError(503, 'OTA_WEBHOOK_RETRY');
      }
      throw error;
    }
  }

  private async captureAndPersist(accountId: string, request: WebhookRequest): Promise<void> {
    const payloadHash = digest(request.rawBody);
    // Verify inside the short read snapshot so the authenticated IDs can select
    // their pre-verification evidence without scanning the account catalog.
    const prepared = await this.prisma.$transaction(async (tx) => {
      const [account] = await tx.$queryRaw<IngressAccount[]>`
        SELECT a."id" AS "accountId", a."tenantId", a."propertyId", a."providerId",
               a."credentialNonce", a."credentialKeyVersion", a."inboundRevision"::text AS "accountRevision",
               t."inboundRevision"::text AS "tenantRevision", p."inboundRevision"::text AS "propertyRevision",
               p."currency" AS "propertyCurrency",
               v."inboundRevision"::text AS "providerRevision", v."code" AS "providerCode"
        FROM "ota_channel_accounts" a
        JOIN "tenants" t ON t."id" = a."tenantId"
        JOIN "properties" p ON p."tenantId" = a."tenantId" AND p."id" = a."propertyId"
        JOIN "ota_providers" v ON v."id" = a."providerId"
        WHERE a."id" = ${accountId}::uuid AND a."status" = 'CONNECTED'
          AND t."status" <> 'SUSPENDED' AND p."isActive" AND v."isActive"
          AND a."credentialsRevokedAt" IS NULL AND a."credentialNonce" IS NOT NULL
          AND a."credentialKeyVersion" IS NOT NULL
      `;
      if (!account) throw rejected();
      const scope = { accountId: account.accountId, tenantId: account.tenantId, propertyId: account.propertyId };

      let capability: WebhookIngestCapability;
      let provider: WebhookSnapshotV2['provenance']['provider'];
      try {
        const adapter = this.registry.resolve(account.providerCode);
        const { adapterId, adapterVersion, integrationStatus } = adapter.descriptor;
        if (integrationStatus !== 'TEST_ONLY') throw rejected();
        capability = this.registry.requireCapability(adapter, 'webhookIngest');
        provider = {
          id: account.providerId, code: account.providerCode, revision: account.providerRevision,
          isActive: true, adapterId, adapterVersion, integrationStatus,
        };
      } catch {
        throw rejected();
      }

      const revision = { credentialNonce: account.credentialNonce, credentialKeyVersion: account.credentialKeyVersion };
      const credentials = await this.credentials.openCredentials(scope, revision, tx).catch((error: unknown) => {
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

      const delivery = await this.parseDelivery(capability, request);
      const { identity: event } = delivery;
      const externalEventId = event.externalEventId === null
        ? 'webhook:body:' + digest(JSON.stringify([provider.adapterId, payloadHash]))
        : 'webhook:event:' + digest(JSON.stringify([provider.adapterId, event.externalEventId]));
      const identity = { tenantId: scope.tenantId, accountId: scope.accountId, externalEventId };
      const propertyBefore = await readWebhookPropertyMapping(tx, scope);
      const mappedProperty = propertyBefore?.status === 'ACTIVE' && propertyBefore.externalPropertyId === event.externalPropertyId;
      const prior = mappedProperty && await tx.otaWebhookEvent.findUnique({
        where: { tenantId_accountId_externalEventId: identity, propertyId: scope.propertyId },
        select: { id: true },
      });
      let capture: IngressBaseline['capture'];
      if (mappedProperty && !prior) {
        let normalized: NormalizedWebhookEvent | undefined;
        try {
          normalized = this.normalize(delivery, account.propertyCurrency);
        } catch (error) {
          // A concurrent writer can still establish an exact retry. Return the
          // validation error only after the authoritative locked receipt check.
          if (!(error instanceof OtaWebhookError)) throw error;
          capture = { error };
        }
        if (normalized) capture = { normalized, rooms: await readWebhookMappingEvidence(tx, scope, normalized) };
      }
      return { scope, account, provider, propertyBefore, capture, event, externalEventId };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });

    await this.persist(prepared.scope, prepared, prepared.event, prepared.externalEventId, payloadHash);
  }

  private async parseDelivery(capability: WebhookIngestCapability, request: WebhookRequest): Promise<ParsedWebhookDelivery> {
    try {
      const delivery = await capability.parseWebhook(request);
      return { identity: receiptIdentitySchema.parse(delivery.identity), normalize: () => delivery.normalize() };
    } catch {
      throw new OtaWebhookError(400, 'OTA_WEBHOOK_INVALID_EVENT');
    }
  }

  private normalize(delivery: ParsedWebhookDelivery, propertyCurrency: string): NormalizedWebhookEvent {
    let event: NormalizedWebhookEvent;
    try {
      event = normalizedWebhookEventSchema.parse(delivery.normalize());
    } catch (error) {
      if (error instanceof WebhookPricingReview) throw new OtaWebhookError(422, 'OTA_WEBHOOK_MANUAL_REVIEW');
      throw new OtaWebhookError(400, 'OTA_WEBHOOK_INVALID_EVENT');
    }
    const { identity } = delivery;
    if (event.externalPropertyId !== identity.externalPropertyId ||
        event.externalEventId !== identity.externalEventId || event.eventType !== identity.eventType) {
      throw new OtaWebhookError(400, 'OTA_WEBHOOK_INVALID_EVENT');
    }
    if (event.eventType !== 'CANCEL') {
      let total = new Prisma.Decimal(0);
      for (const room of event.rooms) {
        for (const amount of Object.values(room.nightlyAmounts)) {
          total = total.add(new Prisma.Decimal(amount).mul(room.quantity));
        }
      }
      // The mock snapshot supports INR and a total fully represented by the booked nightly charges.
      if (event.currency !== 'INR' || event.currency !== propertyCurrency || !total.eq(event.totalAmount)) {
        throw new OtaWebhookError(422, 'OTA_WEBHOOK_MANUAL_REVIEW');
      }
    }
    return event;
  }

  private async persist(
    scope: OtaAccountScope,
    { account, provider, propertyBefore, capture }: IngressBaseline,
    event: ParsedWebhookDelivery['identity'],
    externalEventId: string,
    payloadHash: string,
  ): Promise<void> {
    const { tenantId, propertyId, accountId } = scope;
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL lock_timeout = '1500ms'`;
      if (!await lockScopedOtaAccount(tx, scope)) throw rejected();

      // The account is already locked. Parent cascades take the opposite order,
      // so every subsequent explicit row lock must fail immediately on contention.
      const [eligible] = await tx.$queryRaw<{ eligible: boolean }[]>`
        SELECT true AS "eligible"
        FROM "ota_channel_accounts" a
        JOIN "tenants" t ON t."id" = a."tenantId"
        JOIN "properties" p ON p."tenantId" = a."tenantId" AND p."id" = a."propertyId"
        JOIN "ota_providers" v ON v."id" = a."providerId"
        WHERE a."id" = ${accountId}::uuid AND a."tenantId" = ${tenantId}::uuid AND a."propertyId" = ${propertyId}::uuid
          AND a."providerId" = ${account.providerId}::uuid AND v."isActive"
          AND a."inboundRevision" = ${account.accountRevision}::bigint
          AND t."inboundRevision" = ${account.tenantRevision}::bigint
          AND p."inboundRevision" = ${account.propertyRevision}::bigint
          AND v."inboundRevision" = ${account.providerRevision}::bigint
          AND a."status" = 'CONNECTED' AND t."status" <> 'SUSPENDED' AND p."isActive"
          AND a."credentialsRevokedAt" IS NULL
          AND a."encryptedCredentials" IS NOT NULL AND a."credentialAuthTag" IS NOT NULL
          AND a."credentialNonce" = ${account.credentialNonce}
          AND a."credentialKeyVersion" = ${account.credentialKeyVersion}
        FOR SHARE OF t, p, v NOWAIT
      `;
      if (!eligible) throw rejected();
      const [mapping] = await tx.$queryRaw<{ id: string; revision: string }[]>`
        SELECT id, "inboundRevision"::text AS "revision"
        FROM "ota_property_mappings"
        WHERE "tenantId" = ${tenantId}::uuid AND "propertyId" = ${propertyId}::uuid AND "accountId" = ${accountId}::uuid
          AND "status" = 'ACTIVE' AND "externalPropertyId" = ${event.externalPropertyId}
        FOR SHARE NOWAIT
      `;
      if (!mapping) throw rejected();

      const identity = { tenantId, accountId, externalEventId };
      const prior = await tx.otaWebhookEvent.findUnique({
        where: { tenantId_accountId_externalEventId: identity, propertyId },
        select: { payloadHash: true },
      });
      if (prior) {
        if (prior.payloadHash !== payloadHash) throw new OtaWebhookError(409, 'OTA_WEBHOOK_EVENT_CONFLICT');
        return;
      }

      if (!propertyBefore || mapping.id !== propertyBefore.id || mapping.revision !== propertyBefore.revision) throw rejected();
      if (!capture) throw new OtaWebhookError(503, 'OTA_WEBHOOK_RETRY');
      if ('error' in capture) throw capture.error;
      const { normalized } = capture;
      await lockWebhookMappingEvidence(tx, scope, normalized, capture.rooms);
      const rooms = await readWebhookMappingEvidence(tx, scope, normalized);
      if (!isDeepStrictEqual(rooms, capture.rooms)) throw rejected();

      const snapshot: WebhookSnapshotV2 = {
        schemaVersion: 2,
        event: normalized,
        provenance: {
          accountCredentialRevision: account.accountRevision,
          tenantRevision: account.tenantRevision,
          provider,
          propertyMapping: {
            id: mapping.id, revision: mapping.revision, status: 'ACTIVE',
            externalPropertyId: event.externalPropertyId, propertyId, propertyRevision: account.propertyRevision,
          },
          rooms,
        },
      };
      const receivedAt = new Date();
      const saved = await tx.otaWebhookEvent.create({
        data: {
          ...identity,
          propertyId,
          eventType: reservationTypes[event.eventType],
          payloadHash,
          signatureValid: true,
          receivedAt,
          status: 'QUEUED',
        },
        select: { id: true },
      });
      const envelope = this.payloadEncryption.encrypt(snapshot, { ...scope, eventId: saved.id, payloadHash }, receivedAt);
      await tx.otaWebhookPayload.create({
        data: { ...scope, eventId: saved.id, createdAt: receivedAt, ...envelope },
      });
      const idempotencyKey = 'ota-webhook:' + digest(JSON.stringify([accountId, externalEventId]));
      // The inbound-only association fields are deliberately hidden from
      // the generic Prisma job client used by Phase 8F.
      await tx.$executeRaw`
        INSERT INTO "ota_sync_jobs" (
          "id", "tenantId", "propertyId", "accountId", "direction", "entityType", "entityId",
          "inboundReceiptId", "inboundAccountId", "idempotencyKey", "payloadHash", "updatedAt"
        ) VALUES (
          ${randomUUID()}::uuid, ${tenantId}::uuid, ${propertyId}::uuid, ${accountId}::uuid, 'INBOUND', 'RESERVATION',
          ${saved.id}, ${saved.id}::uuid, ${accountId}::uuid, ${idempotencyKey}, ${payloadHash}, ${receivedAt}
        )
      `;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  }
}
