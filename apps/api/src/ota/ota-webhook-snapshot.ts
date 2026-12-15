import { OtaMappingStatus, OtaProviderCode } from '@prisma/client';
import { z } from 'zod';
import { normalizedWebhookEventSchema } from './adapters/core/normalized-webhook-event';

const id = z.string().uuid();
const revision = z.string().regex(/^[1-9][0-9]{0,18}$/)
  .refine((value) => value.length < 19 || value <= '9223372036854775807');
const identityRevision = z.union([z.literal('0'), revision]);
const externalId = z.string().min(1).max(150);
const mapping = { id, revision, status: z.nativeEnum(OtaMappingStatus) };
const roomTarget = {
  roomTypeId: id, roomTypeRevision: revision, roomTypeActive: z.boolean(),
};

const roomMapping = z.object({ ...mapping, ...roomTarget }).strict();
const ratePlanMapping = z.object({
  ...mapping, ...roomTarget,
  ratePlanId: id, ratePlanRevision: revision, ratePlanActive: z.boolean(),
  ratePlanRoomTypeId: id.nullable(),
}).strict();

export const webhookSnapshotV2Schema = z.object({
  schemaVersion: z.literal(2),
  event: normalizedWebhookEventSchema,
  provenance: z.object({
    accountCredentialRevision: revision,
    tenantRevision: revision,
    provider: z.object({
      id, code: z.nativeEnum(OtaProviderCode), revision, isActive: z.literal(true),
      adapterId: z.string().max(64).regex(/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/),
      adapterVersion: z.string().max(32).regex(/^\d+\.\d+\.\d+$/),
      integrationStatus: z.literal('TEST_ONLY'),
    }).strict(),
    propertyMapping: z.object({
      ...mapping, status: z.literal(OtaMappingStatus.ACTIVE), externalPropertyId: externalId,
      propertyId: id, propertyRevision: revision,
    }).strict(),
    rooms: z.array(z.object({
      externalRoomId: externalId, identityRevision,
      mapping: roomMapping.nullable(),
      ratePlan: z.object({ externalRatePlanId: externalId, identityRevision, mapping: ratePlanMapping.nullable() }).strict().nullable(),
    }).strict()).max(50),
  }).strict(),
}).strict().refine(({ event, provenance }) => {
  if (event.externalPropertyId !== provenance.propertyMapping.externalPropertyId) return false;
  const rooms = event.eventType === 'CANCEL' ? [] : event.rooms;
  return provenance.rooms.length === rooms.length && rooms.every((room, i) =>
    room.externalRoomId === provenance.rooms[i].externalRoomId &&
    (room.externalRatePlanId ?? null) === (provenance.rooms[i].ratePlan?.externalRatePlanId ?? null),
  );
});

export type WebhookSnapshotV2 = z.infer<typeof webhookSnapshotV2Schema>;
export type WebhookSnapshot = z.infer<typeof normalizedWebhookEventSchema> | WebhookSnapshotV2;
