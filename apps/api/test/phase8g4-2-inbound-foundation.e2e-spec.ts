import { randomUUID } from 'node:crypto';
import { OtaProviderCode, Prisma, PrismaClient, ReservationSource } from '@prisma/client';

const databaseUrl = process.env.MINT_OTA_STAGE1_DATABASE_URL;
const databaseName = /^mint_ota_stage1_[a-z0-9]+$/;
const describeStage1 = databaseUrl ? describe : describe.skip;

const revisionTables = [
  'tenants', 'properties', 'room_types', 'rate_plans', 'ota_providers',
  'ota_channel_accounts', 'ota_property_mappings', 'ota_room_mappings', 'ota_rate_plan_mappings',
] as const;
type RevisionTable = (typeof revisionTables)[number];
type LinkedJob = Prisma.OtaSyncJobUncheckedCreateInput & {
  inboundReceiptId: string | null;
  inboundAccountId: string | null;
};
const credentialFields = {
  encryptedCredentials: 'synthetic-ciphertext', credentialNonce: 'synthetic-nonce',
  credentialAuthTag: 'synthetic-tag', credentialKeyVersion: 1,
};

async function revision(db: Prisma.TransactionClient, table: RevisionTable, id: string): Promise<bigint> {
  const rows = await db.$queryRaw<{ inboundRevision: bigint }[]>`
    SELECT "inboundRevision" FROM ${Prisma.raw('"' + table + '"')} WHERE "id" = ${id}::uuid
  `;
  return rows[0].inboundRevision;
}

function scope(tenantId: string, propertyId: string, accountId: string) {
  return { tenantId, propertyId, accountId };
}

describeStage1('Phase 8G.4.2 Stage 1 inbound PostgreSQL foundation', () => {
  let prisma: PrismaClient;

  beforeAll(async () => {
    const url = new URL(databaseUrl!);
    if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
        !databaseName.test(url.pathname.slice(1))) {
      throw new Error('Stage 1 tests require an explicitly named isolated local PostgreSQL database');
    }
    prisma = new PrismaClient({ datasourceUrl: url.toString() });
    const [database] = await prisma.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`;
    if (database.name !== url.pathname.slice(1)) throw new Error('Stage 1 database name mismatch');
  });

  afterAll(async () => {
    await prisma?.$disconnect();
  });

  async function tenant() {
    return prisma.tenant.create({
      data: { name: 'Stage 1 fixture', slug: randomUUID(), contactEmail: 'stage1@example.test' },
    });
  }

  async function property(tenantId: string) {
    return prisma.property.create({
      data: { tenantId, name: 'Stage 1 property', timezone: 'UTC', currency: 'INR', countryCode: 'IN', city: 'Test city' },
    });
  }

  async function account(tenantId: string, propertyId: string, code: OtaProviderCode = 'BOOKING_COM') {
    const provider = await prisma.otaProvider.findUniqueOrThrow({ where: { code } });
    return prisma.otaChannelAccount.create({
      data: { tenantId, propertyId, providerId: provider.id, status: 'CONNECTED' },
    });
  }

  async function fixture() {
    const t = await tenant();
    const p = await property(t.id);
    const a = await account(t.id, p.id);
    return scope(t.id, p.id, a.id);
  }

  async function receipt(owner: ReturnType<typeof scope>) {
    return prisma.otaWebhookEvent.create({
      data: {
        ...owner, externalEventId: randomUUID(), eventType: 'RESERVATION_NEW', status: 'QUEUED',
        signatureValid: true, payloadHash: 'a'.repeat(64),
      },
    });
  }

  function linkedJob(owner: ReturnType<typeof scope>, receiptId: string): LinkedJob {
    return {
      ...owner, direction: 'INBOUND', entityType: 'RESERVATION', entityId: receiptId,
      inboundReceiptId: receiptId, inboundAccountId: owner.accountId, idempotencyKey: randomUUID(),
      payloadHash: 'a'.repeat(64),
    };
  }

  async function insertLinkedJob(job: LinkedJob) {
    const [saved] = await prisma.$queryRaw<{ id: string; inboundReceiptId: string }[]>`
      INSERT INTO ota_sync_jobs
        (id, "tenantId", "propertyId", "accountId", direction, "entityType", "entityId", "inboundReceiptId",
         "inboundAccountId", "idempotencyKey", "payloadHash", status, "updatedAt")
      VALUES (${randomUUID()}::uuid, ${job.tenantId}::uuid, ${job.propertyId}::uuid, ${job.accountId}::uuid,
        ${job.direction}::"OtaSyncDirection", ${job.entityType}::"OtaSyncEntityType", ${job.entityId ?? null},
        ${job.inboundReceiptId}::uuid, ${job.inboundAccountId}::uuid, ${job.idempotencyKey},
        ${job.payloadHash}, ${job.status ?? 'QUEUED'}::"OtaSyncJobStatus", now())
      RETURNING id, "inboundReceiptId"
    `;
    return saved;
  }

  it('assigns revisions on insert and advances every processing scope and mapping on change and reversion', async () => {
    const installed = await prisma.$queryRaw<{ tableName: string }[]>`
      SELECT c.relname AS "tableName"
      FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
      WHERE t.tgname = 'maintain_ota_inbound_revision' AND t.tgenabled = 'O'
        AND c.relnamespace = current_schema()::regnamespace
    `;
    expect(installed.map((entry) => entry.tableName).sort()).toEqual([...revisionTables].sort());

    const owner = await fixture();
    const secondProperty = await property(owner.tenantId);
    const provider = await prisma.otaProvider.findUniqueOrThrow({ where: { code: 'BOOKING_COM' } });
    const room = await prisma.roomType.create({
      data: { tenantId: owner.tenantId, propertyId: owner.propertyId, code: 'ROOM', name: 'Room', totalPhysicalRooms: 3, defaultBaseRate: 100 },
    });
    const plan = await prisma.ratePlan.create({
      data: { tenantId: owner.tenantId, propertyId: owner.propertyId, roomTypeId: room.id, code: 'RATE', name: 'Rate' },
    });
    const propertyMap = await prisma.otaPropertyMapping.create({
      data: { ...owner, externalPropertyId: 'property-original' },
    });
    const roomMap = await prisma.otaRoomMapping.create({
      data: { ...owner, externalRoomId: 'room-original', roomTypeId: room.id },
    });
    const planMap = await prisma.otaRatePlanMapping.create({
      data: { ...owner, externalRatePlanId: 'plan-original', roomTypeId: room.id, ratePlanId: plan.id },
    });

    const cases: { table: RevisionTable; id: string; change: () => Promise<unknown>; revert: () => Promise<unknown> }[] = [
      { table: 'tenants', id: owner.tenantId,
        change: () => prisma.tenant.update({ where: { id: owner.tenantId }, data: { status: 'SUSPENDED' } }),
        revert: () => prisma.tenant.update({ where: { id: owner.tenantId }, data: { status: 'TRIAL' } }) },
      { table: 'properties', id: owner.propertyId,
        change: () => prisma.property.updateMany({ where: { tenantId: owner.tenantId }, data: { isActive: false } }),
        revert: () => prisma.property.updateMany({ where: { tenantId: owner.tenantId }, data: { isActive: true } }) },
      { table: 'room_types', id: room.id,
        change: () => prisma.roomType.update({ where: { id: room.id }, data: { isActive: false } }),
        revert: () => prisma.roomType.update({ where: { id: room.id }, data: { isActive: true } }) },
      { table: 'rate_plans', id: plan.id,
        change: () => prisma.ratePlan.update({ where: { id: plan.id }, data: { roomTypeId: null } }),
        revert: () => prisma.ratePlan.update({ where: { id: plan.id }, data: { roomTypeId: room.id } }) },
      { table: 'ota_providers', id: provider.id,
        change: () => prisma.otaProvider.update({ where: { id: provider.id }, data: { isActive: false } }),
        revert: () => prisma.otaProvider.update({ where: { id: provider.id }, data: { isActive: true } }) },
      { table: 'ota_channel_accounts', id: owner.accountId,
        change: () => prisma.$executeRaw`
          UPDATE ota_channel_accounts
          SET "encryptedCredentials" = 'test', "credentialNonce" = 'new', "credentialAuthTag" = 'test',
              "credentialKeyVersion" = 1, "inboundRevision" = 1
          WHERE id = ${owner.accountId}::uuid
        `,
        revert: () => prisma.otaChannelAccount.update({
          where: { id: owner.accountId },
          data: { encryptedCredentials: null, credentialNonce: null, credentialAuthTag: null, credentialKeyVersion: null },
        }) },
      { table: 'ota_property_mappings', id: propertyMap.id,
        change: () => prisma.otaPropertyMapping.update({ where: { id: propertyMap.id }, data: { externalPropertyId: 'changed' } }),
        revert: () => prisma.otaPropertyMapping.update({ where: { id: propertyMap.id }, data: { externalPropertyId: 'property-original' } }) },
      { table: 'ota_room_mappings', id: roomMap.id,
        change: () => prisma.otaRoomMapping.update({ where: { id: roomMap.id }, data: { externalRoomId: 'changed' } }),
        revert: () => prisma.otaRoomMapping.update({ where: { id: roomMap.id }, data: { externalRoomId: 'room-original' } }) },
      { table: 'ota_rate_plan_mappings', id: planMap.id,
        change: () => prisma.otaRatePlanMapping.update({ where: { id: planMap.id }, data: { status: 'INACTIVE' } }),
        revert: () => prisma.otaRatePlanMapping.update({ where: { id: planMap.id }, data: { status: 'ACTIVE' } }) },
    ];
    const secondPropertyBefore = await revision(prisma, 'properties', secondProperty.id);
    for (const { table, id, change, revert } of cases) {
      const start = await revision(prisma, table, id);
      expect(start).toBeGreaterThanOrEqual(1n);
      if (table !== 'ota_providers') expect(start).toBeGreaterThan(1n);
      await change();
      const changed = await revision(prisma, table, id);
      expect(changed).toBeGreaterThan(start);
      await revert();
      expect(await revision(prisma, table, id)).toBeGreaterThan(changed);
    }
    expect(await revision(prisma, 'properties', secondProperty.id)).toBeGreaterThan(secondPropertyBefore);
    expect(await prisma.property.findUniqueOrThrow({ where: { id: owner.propertyId } }))
      .not.toHaveProperty('inboundRevision');
  });

  it('disregards revision-only writes, cosmetic and health changes, and advances credentials and connection transitions', async () => {
    const owner = await fixture();
    const map = await prisma.otaPropertyMapping.create({ data: { ...owner, externalPropertyId: 'test' } });
    const originalAccount = await revision(prisma, 'ota_channel_accounts', owner.accountId);
    const originalMapping = await revision(prisma, 'ota_property_mappings', map.id);
    await prisma.$executeRaw`UPDATE ota_channel_accounts SET "inboundRevision" = 1, "lastHealthCheckAt" = now() WHERE id = ${owner.accountId}::uuid`;
    await prisma.otaPropertyMapping.update({ where: { id: map.id }, data: { externalPropertyName: 'Display only' } });
    expect(await revision(prisma, 'ota_channel_accounts', owner.accountId)).toBe(originalAccount);
    expect(await revision(prisma, 'ota_property_mappings', map.id)).toBe(originalMapping);

    const changes = [
      credentialFields,
      { credentialAuthTag: 'replacement-tag' },
      { encryptedCredentials: 'replacement-ciphertext' },
      { credentialNonce: 'replacement-nonce' },
      { credentialKeyVersion: 2 },
      { credentialsUpdatedAt: new Date() },
      { credentialsRevokedAt: new Date() },
      { credentialsRevokedAt: null },
      { status: 'DISABLED' as const },
      { status: 'CONNECTED' as const },
    ];
    let previous = originalAccount;
    for (const data of changes) {
      await prisma.otaChannelAccount.update({ where: { id: owner.accountId }, data });
      const next = await revision(prisma, 'ota_channel_accounts', owner.accountId);
      expect(next).toBeGreaterThan(previous);
      previous = next;
    }
  });

  it('assigns fresh revisions on direct insert and delete/recreate with the same mapping ID', async () => {
    const owner = await fixture();
    const id = randomUUID();
    const rollback = new Error('Rollback delete/recreate fixture');
    await expect(prisma.$transaction(async (tx) => {
      const insert = (suppliedRevision: bigint) => tx.$queryRaw<{ inboundRevision: bigint }[]>`
        INSERT INTO ota_property_mappings
          (id, "tenantId", "propertyId", "accountId", "externalPropertyId", "updatedAt", "inboundRevision")
        VALUES (${id}::uuid, ${owner.tenantId}::uuid, ${owner.propertyId}::uuid, ${owner.accountId}::uuid,
          'same-mapping', now(), ${suppliedRevision})
        RETURNING "inboundRevision"
      `;
      const [first] = await insert(1n);
      expect(first.inboundRevision).toBeGreaterThan(1n);
      await tx.otaPropertyMapping.delete({ where: { id } });
      const [second] = await insert(first.inboundRevision);
      expect(second.inboundRevision).toBeGreaterThan(first.inboundRevision);
      throw rollback;
    })).rejects.toBe(rollback);
  });

  it('limits receipt associations to one inbound reservation job and enforces receipt and account scope', async () => {
    const owner = await fixture();
    const event = await receipt(owner);
    const otherProperty = await property(owner.tenantId);
    const otherAccount = await account(owner.tenantId, otherProperty.id);
    const samePropertyAccount = await account(owner.tenantId, owner.propertyId, 'EXPEDIA');
    const otherTenant = await fixture();

    for (const wrongScope of [
      scope(owner.tenantId, otherProperty.id, otherAccount.id),
      scope(owner.tenantId, owner.propertyId, samePropertyAccount.id),
      otherTenant,
    ]) {
      await expect(insertLinkedJob(linkedJob(wrongScope, event.id)))
        .rejects.toMatchObject({ meta: { code: '23503', message: expect.stringContaining('ota_sync_jobs_inbound_receipt_fkey') } });
    }

    // Older receipt FKs allow a mismatched property in the same tenant. Even
    // matching that receipt tuple must not let a new associated job use it.
    const forgedScope = scope(owner.tenantId, otherProperty.id, owner.accountId);
    const mismatchedReceipt = await receipt(forgedScope);
    await expect(insertLinkedJob(linkedJob(forgedScope, mismatchedReceipt.id)))
      .rejects.toMatchObject({ meta: { code: '23503', message: expect.stringContaining('ota_sync_jobs_inbound_account_fkey') } });

    const approved = linkedJob(owner, event.id);
    for (const invalid of [
      { ...approved, direction: 'OUTBOUND' as const },
      { ...approved, entityType: 'INVENTORY' as const },
      { ...approved, entityId: randomUUID() },
      { ...approved, inboundAccountId: null },
      { ...approved, inboundReceiptId: null },
      { ...approved, status: 'RUNNING' as const },
    ]) {
      await expect(insertLinkedJob(invalid)).rejects.toThrow(/chk_ota_sync_job_inbound_receipt/);
    }
    await expect(insertLinkedJob(approved)).resolves.toMatchObject({ inboundReceiptId: event.id });
    await expect(insertLinkedJob(linkedJob(owner, event.id)))
      .rejects.toMatchObject({ meta: { code: '23505', message: expect.stringContaining('"inboundReceiptId"') } });
  });

  it('admits one concurrent associated inbound runner per account without affecting outbound or historical jobs', async () => {
    const owner = await fixture();
    for (const direction of ['OUTBOUND', 'INBOUND', 'INBOUND'] as const) {
      await expect(prisma.otaSyncJob.create({
        data: {
          ...owner, direction, entityType: direction === 'OUTBOUND' ? 'INVENTORY' : 'RESERVATION',
          status: 'RUNNING', idempotencyKey: randomUUID(), payloadHash: 'b'.repeat(64),
        },
      })).resolves.toMatchObject({ direction, status: 'RUNNING' });
    }

    const jobs = await Promise.all([receipt(owner), receipt(owner)]);
    const queued = await Promise.all(jobs.map((event) => insertLinkedJob(linkedJob(owner, event.id))));
    const attempts = await Promise.allSettled(queued.map((job) => prisma.otaSyncJob.update({
      where: { id: job.id },
      data: {
        status: 'RUNNING', attemptCount: 1, leaseOwner: job.id,
        leaseExpiresAt: new Date(Date.now() + 60_000),
      },
    })));
    expect(attempts.filter((attempt) => attempt.status === 'fulfilled')).toHaveLength(1);
    expect(attempts).toContainEqual(expect.objectContaining({
      status: 'rejected', reason: expect.objectContaining({ code: 'P2002' }),
    }));
    const [running] = await prisma.$queryRaw<{ associated: bigint; historical: bigint }[]>`
      SELECT count(*) FILTER (WHERE "inboundReceiptId" IS NOT NULL AND direction = 'INBOUND') AS associated,
             count(*) FILTER (WHERE "inboundReceiptId" IS NULL AND "inboundAccountId" IS NULL) AS historical
      FROM ota_sync_jobs WHERE "accountId" = ${owner.accountId}::uuid AND status = 'RUNNING'
    `;
    expect(running).toEqual({ associated: 1n, historical: 3n });
  });

  it('assigns account and mapping revisions under a restricted runtime role', async () => {
    const owner = await fixture();
    const originalAccount = await revision(prisma, 'ota_channel_accounts', owner.accountId);
    const role = Prisma.raw(`"stage1_runtime_${randomUUID().replaceAll('-', '')}"`);
    const rollback = new Error('Rollback isolated runtime role and its fixtures');
    await expect(prisma.$transaction(async (tx) => {
      await tx.$executeRaw`CREATE ROLE ${role} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`;
      await tx.$executeRaw`GRANT USAGE ON SCHEMA public TO ${role}`;
      await tx.$executeRaw`GRANT SELECT, INSERT, UPDATE ON ota_channel_accounts, ota_property_mappings TO ${role}`;
      await tx.$executeRaw`SET LOCAL ROLE ${role}`;

      const [privileges] = await tx.$queryRaw<{
        superuser: boolean; bypassRls: boolean; sequenceUpdate: boolean; schemaCreate: boolean;
      }[]>`
        SELECT rolsuper AS superuser, rolbypassrls AS "bypassRls",
               has_sequence_privilege(current_user, 'public.ota_inbound_revision_seq', 'UPDATE') AS "sequenceUpdate",
               has_schema_privilege(current_user, 'public', 'CREATE') AS "schemaCreate"
        FROM pg_roles WHERE rolname = current_user
      `;
      expect(privileges).toEqual({ superuser: false, bypassRls: false, sequenceUpdate: false, schemaCreate: false });
      await tx.$executeRaw`
        DO $$
        BEGIN
          BEGIN
            PERFORM setval('public.ota_inbound_revision_seq', 0);
            RAISE EXCEPTION 'Runtime role unexpectedly reached setval';
          EXCEPTION WHEN insufficient_privilege THEN NULL;
          END;
          BEGIN
            ALTER TABLE public.ota_channel_accounts DISABLE TRIGGER maintain_ota_inbound_revision;
            RAISE EXCEPTION 'Runtime role unexpectedly disabled a trigger';
          EXCEPTION WHEN insufficient_privilege THEN NULL;
          END;
          BEGIN
            ALTER TABLE public.ota_property_mappings ADD COLUMN stage1_runtime_forbidden integer;
            RAISE EXCEPTION 'Runtime role unexpectedly altered a table';
          EXCEPTION WHEN insufficient_privilege THEN NULL;
          END;
        END
        $$;
      `;

      await tx.otaChannelAccount.update({ where: { id: owner.accountId }, data: { status: 'DISABLED' } });
      expect(await revision(tx, 'ota_channel_accounts', owner.accountId)).toBeGreaterThan(originalAccount);
      const map = await tx.otaPropertyMapping.create({ data: { ...owner, externalPropertyId: 'runtime-created' } });
      const inserted = await revision(tx, 'ota_property_mappings', map.id);
      expect(inserted).toBeGreaterThan(1n);
      await tx.otaPropertyMapping.updateMany({ where: { id: map.id }, data: { externalPropertyId: 'runtime-updated' } });
      expect(await revision(tx, 'ota_property_mappings', map.id)).toBeGreaterThan(inserted);
      throw rollback;
    })).rejects.toBe(rollback);
  });

  it('serializes concurrent updates to the same revision-bearing row', async () => {
    const owner = await fixture();
    const map = await prisma.otaPropertyMapping.create({ data: { ...owner, externalPropertyId: 'initial' } });
    const original = await revision(prisma, 'ota_property_mappings', map.id);
    const update = (name: string) => prisma.$queryRaw<{ inboundRevision: bigint }[]>`
      UPDATE ota_property_mappings
      SET "externalPropertyId" = ${name}, "inboundRevision" = 1
      WHERE id = ${map.id}::uuid
      RETURNING "inboundRevision"
    `;
    const [[first], [second]] = await Promise.all([update('concurrent-a'), update('concurrent-b')]);
    expect(first.inboundRevision).toBeGreaterThan(original);
    expect(second.inboundRevision).toBeGreaterThan(original);
    expect(first.inboundRevision).not.toBe(second.inboundRevision);
    const newest = first.inboundRevision > second.inboundRevision ? first.inboundRevision : second.inboundRevision;
    expect(await revision(prisma, 'ota_property_mappings', map.id)).toBe(newest);
  });

  it('admits only one simultaneous receipt association and excludes legacy entityId-only jobs', async () => {
    const owner = await fixture();
    const event = await receipt(owner);
    const legacy = await prisma.otaSyncJob.create({
      data: {
        ...owner, direction: 'INBOUND', entityType: 'RESERVATION', entityId: event.id,
        idempotencyKey: randomUUID(), payloadHash: 'a'.repeat(64),
      },
    });
    const attempts = await Promise.allSettled([
      insertLinkedJob(linkedJob(owner, event.id)),
      insertLinkedJob(linkedJob(owner, event.id)),
    ]);
    expect(attempts.filter((attempt) => attempt.status === 'fulfilled')).toHaveLength(1);
    expect(attempts).toContainEqual(expect.objectContaining({
      status: 'rejected', reason: expect.objectContaining({ meta: { code: '23505', message: expect.any(String) } }),
    }));
    const jobs = await prisma.$queryRaw<{ id: string }[]>`
      SELECT id FROM ota_associated_inbound_reservation_jobs WHERE "entityId" = ${event.id}
    `;
    expect(jobs).toHaveLength(1);
    expect(jobs[0].id).not.toBe(legacy.id);
    await expect(prisma.$executeRaw`
      UPDATE ota_sync_jobs SET "inboundReceiptId" = NULL, "inboundAccountId" = NULL WHERE id = ${jobs[0].id}::uuid
    `).rejects.toThrow(/Associated inbound job receipt identity is immutable/);
    const replacement = await receipt(owner);
    await expect(prisma.$executeRaw`
      UPDATE ota_sync_jobs SET "inboundReceiptId" = ${replacement.id}::uuid, "entityId" = ${replacement.id}
      WHERE id = ${jobs[0].id}::uuid
    `).rejects.toThrow(/Associated inbound job receipt identity is immutable/);
  });

  it('supports unresolved bindings and enforces account identity, reservation scope, and ordering evidence', async () => {
    const owner = await fixture();
    const otherTenant = await fixture();
    const otherProperty = await property(owner.tenantId);
    const otherAccount = await account(owner.tenantId, owner.propertyId, 'EXPEDIA');
    const otherPropertyAccount = await account(owner.tenantId, otherProperty.id);
    async function reservation(
      tenantId: string, propertyId: string, externalReservationId: string,
      otaAccountId?: string, source: ReservationSource = 'BOOKING_COM',
    ) {
      const saved = await prisma.reservation.create({
        data: {
          tenantId, propertyId, externalReservationId, reservationCode: randomUUID(),
          source, checkInDate: new Date('2027-01-01'), checkOutDate: new Date('2027-01-02'),
          nights: 1, currency: 'INR', totalAmount: 0, guestName: 'OTA guest',
        },
      });
      if (otaAccountId) {
        await prisma.$executeRaw`
          UPDATE reservations SET "otaAccountId" = ${otaAccountId}::uuid WHERE id = ${saved.id}::uuid
        `;
      }
      return saved;
    }
    const identity = { ...owner, externalReservationId: 'external-booking' };
    const hold = await prisma.otaReservationBinding.create({ data: { ...identity, requiresReview: true } });
    expect(hold).toMatchObject({ reservationId: null, requiresReview: true });
    await expect(prisma.otaReservationBinding.create({ data: identity })).rejects.toMatchObject({ code: 'P2002' });
    await expect(prisma.otaReservationBinding.create({
      data: { ...identity, accountId: otherAccount.id, externalReservationId: 'other-account-unresolved' },
    })).resolves.toMatchObject({ reservationId: null });
    await expect(prisma.otaReservationBinding.create({
      data: { ...identity, propertyId: otherProperty.id },
    })).rejects.toMatchObject({ code: 'P2003' });
    await expect(prisma.otaReservationBinding.create({
      data: { ...identity, tenantId: otherTenant.tenantId, propertyId: otherTenant.propertyId },
    })).rejects.toMatchObject({ code: 'P2003' });

    const [local, wrongProperty, wrongTenant, direct, independent, unassigned] = await Promise.all([
      reservation(owner.tenantId, owner.propertyId, identity.externalReservationId, owner.accountId),
      reservation(owner.tenantId, otherProperty.id, 'other-property-booking', otherPropertyAccount.id),
      reservation(otherTenant.tenantId, otherTenant.propertyId, 'other-tenant-booking', otherTenant.accountId),
      reservation(owner.tenantId, owner.propertyId, 'direct-booking', undefined, 'DIRECT'),
      reservation(owner.tenantId, owner.propertyId, 'independent-booking', owner.accountId),
      reservation(owner.tenantId, owner.propertyId, 'unassigned-historical-booking'),
    ]);
    await expect(reservation(owner.tenantId, otherProperty.id, identity.externalReservationId))
      .rejects.toMatchObject({ code: 'P2002' });

    const applied = {
      lastAppliedReservationVersion: 1, lastOrderingScheme: 'mock.sequence', lastOrderingSequence: 1n,
      lastAppliedIntentHash: 'c'.repeat(64),
    };
    for (const candidate of [
      { accountId: otherAccount.id, externalReservationId: identity.externalReservationId, reservationId: local.id },
      { accountId: owner.accountId, externalReservationId: direct.externalReservationId!, reservationId: direct.id },
      { accountId: owner.accountId, externalReservationId: 'mismatched-booking', reservationId: local.id },
      { accountId: owner.accountId, externalReservationId: unassigned.externalReservationId!, reservationId: unassigned.id },
    ]) {
      await expect(prisma.otaReservationBinding.create({
        data: { ...owner, ...candidate, ...applied },
      })).rejects.toThrow(/ota_bindings_reservation_(identity|owner)_fkey/);
    }
    await expect(prisma.otaReservationBinding.create({
      data: { ...owner, ...applied, externalReservationId: independent.externalReservationId!, reservationId: independent.id },
    })).resolves.toMatchObject({ reservationId: independent.id });
    const where = { tenantId_propertyId_accountId_externalReservationId: identity };
    for (const invalidReservation of [wrongTenant, wrongProperty]) {
      await expect(prisma.otaReservationBinding.update({ where, data: { ...applied, reservationId: invalidReservation.id } }))
        .rejects.toMatchObject({ code: 'P2003' });
    }
    await expect(prisma.otaReservationBinding.update({ where, data: applied }))
      .rejects.toThrow(/chk_ota_reservation_binding_applied/);
    await expect(prisma.otaReservationBinding.update({
      where, data: { ...applied, reservationId: local.id, lastOrderingSequence: null },
    })).rejects.toThrow(/chk_ota_reservation_binding_ordering/);
    await expect(prisma.otaReservationBinding.update({
      where, data: { ...applied, reservationId: local.id, requiresReview: false },
    })).resolves.toMatchObject({ reservationId: local.id, lastOrderingSequence: 1n, requiresReview: false });
    const freeProvider = await prisma.otaProvider.findUniqueOrThrow({ where: { code: 'AGODA' } });
    await expect(prisma.otaChannelAccount.update({
      where: { id: owner.accountId }, data: { providerId: freeProvider.id },
    })).rejects.toThrow(/ota_bindings_account_provider_fkey/);

    const bookingProvider = await prisma.otaProvider.findUniqueOrThrow({ where: { code: 'BOOKING_COM' } });
    await expect(prisma.$executeRaw`
      UPDATE ota_providers SET id = ${randomUUID()}::uuid WHERE id = ${bookingProvider.id}::uuid
    `).rejects.toMatchObject({
      meta: { code: '23503', message: expect.stringMatching(/ota_bindings_(provider_code|account_provider)_fkey/) },
    });

    for (const data of [
      { source: 'AGODA' as const }, { externalReservationId: 'changed-booking' },
    ]) {
      await expect(prisma.reservation.update({ where: { id: local.id }, data })).rejects.toMatchObject({ code: 'P2003' });
    }
    await expect(prisma.reservation.update({
      where: { id: local.id }, data: { propertyId: otherProperty.id },
    })).rejects.toThrow(/Canonical OTA reservation ownership is immutable/);
    await expect(prisma.$executeRaw`
      UPDATE reservations SET "otaAccountId" = ${otherAccount.id}::uuid WHERE id = ${local.id}::uuid
    `).rejects.toThrow(/Canonical OTA reservation ownership is immutable/);
    for (const data of [
      { accountId: otherAccount.id }, { externalReservationId: 'changed-binding' },
      { propertyId: otherProperty.id }, { tenantId: otherTenant.tenantId },
      { reservationId: null }, { reservationId: independent.id },
    ]) {
      await expect(prisma.otaReservationBinding.update({ where, data }))
        .rejects.toThrow(/Resolved OTA reservation binding identity is immutable/);
    }
    await expect(prisma.otaReservationBinding.update({
      where, data: { lastAppliedReservationVersion: 2 },
    })).resolves.toMatchObject({ reservationId: local.id, lastAppliedReservationVersion: 2 });

  });
});
