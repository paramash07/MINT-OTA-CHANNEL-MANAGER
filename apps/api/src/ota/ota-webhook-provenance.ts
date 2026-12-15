import { OtaMappingStatus, Prisma } from '@prisma/client';
import { OtaAccountScope } from './ota-credential-access.service';
import { NormalizedWebhookEvent } from './adapters/core/normalized-webhook-event';
import { WebhookSnapshotV2 } from './ota-webhook-snapshot';

type Provenance = WebhookSnapshotV2['provenance'];
export type PropertyMapping = Omit<Provenance['propertyMapping'], 'status' | 'propertyRevision'> & { status: OtaMappingStatus };
type RoomEvidence = Provenance['rooms'][number];
type RoomMapping = { externalRoomId: string } & NonNullable<RoomEvidence['mapping']>;
type RatePlanMapping = { externalRatePlanId: string } & NonNullable<NonNullable<RoomEvidence['ratePlan']>['mapping']>;

export async function readWebhookPropertyMapping(
  tx: Prisma.TransactionClient, scope: OtaAccountScope,
): Promise<PropertyMapping | undefined> {
  const [mapping] = await tx.$queryRaw<PropertyMapping[]>`
    SELECT "id", "inboundRevision"::text AS "revision", "status", "externalPropertyId", "propertyId"
    FROM "ota_property_mappings"
    WHERE "tenantId" = ${scope.tenantId}::uuid AND "propertyId" = ${scope.propertyId}::uuid
      AND "accountId" = ${scope.accountId}::uuid
  `;
  return mapping;
}

function readMappingKeys(scope: OtaAccountScope, event: NormalizedWebhookEvent) {
  const signedRooms = event.eventType === 'CANCEL' ? [] : event.rooms;
  const roomIds = [...new Set(signedRooms.map((room) => room.externalRoomId))];
  const rateIds = [...new Set(signedRooms.flatMap((room) => room.externalRatePlanId ?? []))];
  const keys = [
    ...roomIds.map((externalId) => ({ ...scope, externalId, kind: 'ROOM' })),
    ...rateIds.map((externalId) => ({ ...scope, externalId, kind: 'RATE_PLAN' })),
  ];
  return { signedRooms, roomIds, rateIds, keys };
}

async function lockRows(
  tx: Prisma.TransactionClient, scope: OtaAccountScope, table: Prisma.Sql, ids: string[], mapping = false,
) {
  if (!ids.length) return;
  await tx.$queryRaw`
    SELECT id FROM ${table}
    WHERE "tenantId" = ${scope.tenantId}::uuid AND "propertyId" = ${scope.propertyId}::uuid
      AND id IN (${Prisma.join([...new Set(ids)].map((id) => Prisma.sql`${id}::uuid`))})
      ${mapping ? Prisma.sql`AND "accountId" = ${scope.accountId}::uuid` : Prisma.empty}
    ORDER BY id FOR SHARE NOWAIT
  `;
}

export async function lockWebhookMappingEvidence(
  tx: Prisma.TransactionClient, scope: OtaAccountScope, event: NormalizedWebhookEvent, baseline: RoomEvidence[],
) {
  const rooms = baseline.flatMap(({ mapping }) => mapping ?? []);
  const rates = baseline.flatMap(({ ratePlan }) => ratePlan?.mapping ?? []);
  // Lock referenced targets first, then existing mapping rows, then the
  // external identity keys. A writer changing an unseen key must acquire
  // the same key lock before committing. Try the guards without waiting because
  // a direct writer can already hold a guard and need one of these mapping rows.
  await lockRows(tx, scope, Prisma.sql`"room_types"`, [...rooms, ...rates].map(({ roomTypeId }) => roomTypeId));
  await lockRows(tx, scope, Prisma.sql`"rate_plans"`, rates.map(({ ratePlanId }) => ratePlanId));
  await lockRows(tx, scope, Prisma.sql`"ota_room_mappings"`, rooms.map(({ id }) => id), true);
  await lockRows(tx, scope, Prisma.sql`"ota_rate_plan_mappings"`, rates.map(({ id }) => id), true);
  const { keys } = readMappingKeys(scope, event);
  if (keys.length) {
    await tx.$queryRaw`SELECT 1 FROM "lock_ota_inbound_mapping_keys"(${JSON.stringify(keys)}::jsonb, false)`;
  }
}

export async function readWebhookMappingEvidence(
  tx: Prisma.TransactionClient, scope: OtaAccountScope, event: NormalizedWebhookEvent,
): Promise<RoomEvidence[]> {
  const { signedRooms, roomIds, rateIds, keys } = readMappingKeys(scope, event);
  if (!keys.length) return [];
  const evidence = await tx.$queryRaw<{ kind: 'ROOM' | 'RATE_PLAN'; externalId: string; revision: string }[]>`
    SELECT k.kind, k."externalId", coalesce(l."revision", 0)::text AS "revision"
    FROM jsonb_to_recordset(${JSON.stringify(keys)}::jsonb)
      AS k("tenantId" uuid, "propertyId" uuid, "accountId" uuid, kind text, "externalId" text)
    LEFT JOIN "ota_inbound_mapping_revisions" l ON l."tenantId" = k."tenantId" AND l."propertyId" = k."propertyId"
      AND l."accountId" = k."accountId" AND l."kind" = k.kind AND l."externalId" = k."externalId"
  `;
  const revisions = new Map(evidence.map(({ kind, externalId, revision }) => [kind + ':' + externalId, revision]));
  const rooms = await tx.$queryRaw<RoomMapping[]>`
    SELECT m."id", m."externalRoomId", m."inboundRevision"::text AS "revision", m."status",
           r."id" AS "roomTypeId", r."inboundRevision"::text AS "roomTypeRevision", r."isActive" AS "roomTypeActive"
    FROM "ota_room_mappings" m
    JOIN "room_types" r ON r."tenantId" = m."tenantId" AND r."propertyId" = m."propertyId" AND r."id" = m."roomTypeId"
    WHERE m."tenantId" = ${scope.tenantId}::uuid AND m."propertyId" = ${scope.propertyId}::uuid
      AND m."accountId" = ${scope.accountId}::uuid AND m."externalRoomId" IN (${Prisma.join(roomIds)})
  `;
  const rates = rateIds.length ? await tx.$queryRaw<RatePlanMapping[]>`
    SELECT m."id", m."externalRatePlanId", m."inboundRevision"::text AS "revision", m."status",
           r."id" AS "roomTypeId", r."inboundRevision"::text AS "roomTypeRevision", r."isActive" AS "roomTypeActive",
           p."id" AS "ratePlanId", p."inboundRevision"::text AS "ratePlanRevision", p."isActive" AS "ratePlanActive",
           p."roomTypeId" AS "ratePlanRoomTypeId"
    FROM "ota_rate_plan_mappings" m
    JOIN "room_types" r ON r."tenantId" = m."tenantId" AND r."propertyId" = m."propertyId" AND r."id" = m."roomTypeId"
    JOIN "rate_plans" p ON p."tenantId" = m."tenantId" AND p."propertyId" = m."propertyId" AND p."id" = m."ratePlanId"
    WHERE m."tenantId" = ${scope.tenantId}::uuid AND m."propertyId" = ${scope.propertyId}::uuid
      AND m."accountId" = ${scope.accountId}::uuid AND m."externalRatePlanId" IN (${Prisma.join(rateIds)})
  ` : [];
  const roomMappings = new Map(rooms.map(({ externalRoomId, ...mapping }) => [externalRoomId, mapping]));
  const rateMappings = new Map(rates.map(({ externalRatePlanId, ...mapping }) => [externalRatePlanId, mapping]));

  return signedRooms.map(({ externalRoomId, externalRatePlanId }) => {
    const mapping = roomMappings.get(externalRoomId) ?? null;
    const identityRevision = revisions.get('ROOM:' + externalRoomId);
    if (identityRevision === undefined || (mapping && identityRevision === '0')) throw new Error('Missing room revision evidence');
    let ratePlan: RoomEvidence['ratePlan'] = null;
    if (externalRatePlanId !== undefined) {
      const mapping = rateMappings.get(externalRatePlanId) ?? null;
      const identityRevision = revisions.get('RATE_PLAN:' + externalRatePlanId);
      if (identityRevision === undefined || (mapping && identityRevision === '0')) throw new Error('Missing rate plan revision evidence');
      ratePlan = { externalRatePlanId, mapping, identityRevision };
    }
    return { externalRoomId, mapping, identityRevision, ratePlan };
  });
}
