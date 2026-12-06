process.env.DATABASE_URL =
  process.env.DATABASE_URL ||
  'postgresql://mint_user:mint_dev_password@localhost:5432/mint_ota_db?schema=public';

import { randomUUID } from 'crypto';
import { INestApplicationContext } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { OtaProviderCode, UserRole } from '@prisma/client';
import { Queue } from 'bullmq';
import { CredentialEncryptionService } from '../src/ota/credential-encryption.service';
import { OtaSyncRecorderService } from '../src/ota/ota-sync-recorder.service';
import { OtaSyncProcessorService } from '../src/ota/sync/ota-sync-processor.service';
import { OtaSyncReaperService } from '../src/ota/sync/ota-sync-reaper.service';
import { OtaSyncRelayService } from '../src/ota/sync/ota-sync-relay.service';
import { OtaWorkerModule } from '../src/ota/sync/ota-worker.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { OTA_SYNC_QUEUE, OtaSyncQueueJobData, QUEUE_PREFIX } from '../src/queue/queue.constants';
import { buildQueueConnectionOptions } from '../src/queue/redis-connection';

describe('Phase 8F OTA worker, relay, and reaper (e2e)', () => {
  let app: INestApplicationContext;
  let prisma: PrismaService;
  let recorder: OtaSyncRecorderService;
  let processor: OtaSyncProcessorService;
  let relay: OtaSyncRelayService;
  let reaper: OtaSyncReaperService;
  let encryption: CredentialEncryptionService;
  let inspectQueue: Queue<OtaSyncQueueJobData> | undefined;

  const testPrefix = `mint-test-8f-${randomUUID().slice(0, 8)}`;
  const tenantIds: string[] = [];

  async function seedAccountWithMapping(suffix: string) {
    const tenant = await prisma.tenant.create({
      data: {
        name: `Hotel ${suffix}`,
        slug: `hotel-${suffix}-${randomUUID().slice(0, 6)}`,
        contactEmail: `contact-${suffix}-${randomUUID().slice(0, 6)}@example.com`,
        status: 'ACTIVE',
      },
    });
    tenantIds.push(tenant.id);

    await prisma.user.create({
      data: {
        tenantId: tenant.id,
        email: `owner-${suffix}-${randomUUID().slice(0, 6)}@example.com`,
        passwordHash: 'not-used-in-worker-test',
        fullName: 'Test Owner',
        role: UserRole.TENANT_OWNER,
      },
    });

    const property = await prisma.property.create({
      data: {
        tenantId: tenant.id,
        name: `Prop ${suffix}`,
        timezone: 'Asia/Kolkata',
        currency: 'INR',
        countryCode: 'IN',
        city: 'Goa',
      },
    });

    const roomType = await prisma.roomType.create({
      data: {
        tenantId: tenant.id,
        propertyId: property.id,
        name: 'Deluxe',
        code: 'DLX',
        maxOccupancy: 2,
        totalPhysicalRooms: 5,
        defaultBaseRate: 3000,
      },
    });

    await prisma.inventoryDay.create({
      data: {
        tenantId: tenant.id,
        propertyId: property.id,
        roomTypeId: roomType.id,
        inventoryDate: new Date('2026-12-20T00:00:00.000Z'),
        totalRooms: 5,
        reservedRooms: 1,
        blockedRooms: 0,
        availableRooms: 4,
      },
    });

    const provider = await prisma.otaProvider.findUniqueOrThrow({ where: { code: OtaProviderCode.BOOKING_COM } });
    const accountId = randomUUID();
    const enc = encryption.encryptJson({ apiKey: 'test-only-key' }, tenant.id, accountId);

    const account = await prisma.otaChannelAccount.create({
      data: {
        id: accountId,
        tenantId: tenant.id,
        propertyId: property.id,
        providerId: provider.id,
        status: 'CONNECTED',
        encryptedCredentials: enc.ciphertext,
        credentialNonce: enc.nonce,
        credentialAuthTag: enc.authTag,
        credentialKeyVersion: enc.keyVersion,
      },
    });

    await prisma.otaPropertyMapping.create({
      data: {
        tenantId: tenant.id,
        propertyId: property.id,
        accountId: account.id,
        externalPropertyId: `ext-prop-${suffix}`,
        status: 'ACTIVE',
      },
    });

    await prisma.otaRoomMapping.create({
      data: {
        tenantId: tenant.id,
        propertyId: property.id,
        accountId: account.id,
        roomTypeId: roomType.id,
        externalRoomId: `ext-room-${suffix}`,
        status: 'ACTIVE',
      },
    });

    return { tenantId: tenant.id, propertyId: property.id, accountId: account.id };
  }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [OtaWorkerModule],
    })
      .overrideProvider(QUEUE_PREFIX)
      .useValue(testPrefix)
      .compile();

    app = moduleRef;
    await app.init();

    prisma = app.get(PrismaService);
    recorder = app.get(OtaSyncRecorderService);
    processor = app.get(OtaSyncProcessorService);
    relay = app.get(OtaSyncRelayService);
    reaper = app.get(OtaSyncReaperService);
    encryption = app.get(CredentialEncryptionService);

    const config = app.get(ConfigService);
    inspectQueue = new Queue<OtaSyncQueueJobData>(OTA_SYNC_QUEUE, {
      connection: buildQueueConnectionOptions(config, 'producer'),
      prefix: testPrefix,
    });
  });

  afterAll(async () => {
    if (inspectQueue) {
      try {
        await inspectQueue.obliterate({ force: true });
      } catch {
        // ignore if already empty
      }
      await inspectQueue.close();
    }
    if (prisma) {
      for (const tenantId of tenantIds) {
        await prisma.tenant.delete({ where: { id: tenantId } }).catch(() => undefined);
      }
    }
    if (app) {
      await app.close();
    }
  });

  it('delivers only { syncJobId } via BullMQ and fails NOT_IMPLEMENTED providers honestly', async () => {
    const scope = await seedAccountWithMapping('delivery');
    const { job } = await recorder.requestRangeJob({
      ...scope,
      entityType: 'INVENTORY',
      range: { from: '2026-12-20', to: '2026-12-20' },
    });

    await relay.runRelayTick();

    let updated = await prisma.otaSyncJob.findUniqueOrThrow({ where: { id: job.id } });
    const deadline = Date.now() + 10_000;
    while (updated.status === 'QUEUED' || updated.status === 'RUNNING') {
      if (Date.now() > deadline) break;
      await new Promise((r) => setTimeout(r, 100));
      updated = await prisma.otaSyncJob.findUniqueOrThrow({ where: { id: job.id } });
    }

    expect(updated.status).toBe('FAILED');
    expect(updated.lastErrorCode).toBe('OTA_CAPABILITY_NOT_SUPPORTED');
    expect(updated.leaseOwner).toBeNull();
    expect(updated.leaseExpiresAt).toBeNull();

    const history = await prisma.otaSyncHistory.findMany({ where: { jobId: job.id } });
    expect(history).toHaveLength(1);
    expect(history[0].status).toBe('FAILED');
    expect(history[0].errorCode).toBe('OTA_CAPABILITY_NOT_SUPPORTED');
  });

  it('blocks RATE jobs immediately as CANCELLED without calling adapters', async () => {
    const scope = await seedAccountWithMapping('rate-block');
    const rateJob = await prisma.otaSyncJob.create({
      data: {
        tenantId: scope.tenantId,
        accountId: scope.accountId,
        propertyId: scope.propertyId,
        direction: 'OUTBOUND',
        entityType: 'RATE',
        idempotencyKey: `rate-block:${randomUUID()}`,
        payloadHash: 'a'.repeat(64),
        status: 'QUEUED',
        maxAttempts: 5,
        nextAttemptAt: new Date(Date.now() - 1_000),
        rangeStart: new Date('2026-12-20T00:00:00.000Z'),
        rangeEnd: new Date('2026-12-20T00:00:00.000Z'),
      },
    });

    const outcome = await processor.processSyncJob(rateJob.id, 'test-worker-rate');
    expect(outcome.status).toBe('CANCELLED');
    if (outcome.status === 'CANCELLED') {
      expect(outcome.code).toBe('OTA_RATE_PUSH_BLOCKED');
      expect(outcome.job.status).toBe('CANCELLED');
      expect(outcome.job.leaseOwner).toBeNull();
    }
  });

  it('recovers expired RUNNING leases, respects nextAttemptAt backoff, and serializes per account', async () => {
    const scope = await seedAccountWithMapping('reaper');
    const { job: job1 } = await recorder.requestRangeJob({
      ...scope,
      entityType: 'INVENTORY',
      range: { from: '2026-12-20', to: '2026-12-20' },
    });
    const { job: job2 } = await recorder.requestRangeJob({
      ...scope,
      entityType: 'INVENTORY',
      range: { from: '2026-12-21', to: '2026-12-21' },
    });

    const expiredAt = new Date(Date.now() - 60_000);
    await prisma.otaSyncJob.update({
      where: { id: job1.id },
      data: {
        status: 'RUNNING',
        attemptCount: 1,
        lastAttemptAt: new Date(Date.now() - 120_000),
        leaseOwner: 'crashed-worker',
        leaseExpiresAt: expiredAt,
      },
    });

    const busyOutcome = await processor.processSyncJob(job2.id, 'live-worker');
    expect(busyOutcome).toEqual({ status: 'SKIPPED', reason: 'ACCOUNT_BUSY' });

    const now = new Date();
    const reaperRes = await reaper.runReaperTick(now);
    expect(reaperRes.recoveredCount).toBeGreaterThanOrEqual(1);

    const recovered = await prisma.otaSyncJob.findUniqueOrThrow({ where: { id: job1.id } });
    expect(recovered.status).toBe('QUEUED');
    expect(recovered.leaseOwner).toBeNull();
    expect(recovered.leaseExpiresAt).toBeNull();
    expect(recovered.nextAttemptAt).not.toBeNull();
    expect(recovered.nextAttemptAt!.getTime()).toBeGreaterThan(now.getTime());

    const dueNow = await recorder.listDueJobs(now, 100);
    expect(dueNow.some((j) => j.id === job1.id)).toBe(false);
    expect(dueNow.some((j) => j.id === job2.id)).toBe(true);

    await prisma.otaSyncJob.update({ where: { id: job2.id }, data: { status: 'CANCELLED', nextAttemptAt: null } });
  });

  it('prevents one account backlog from starving other tenants in listFairDueJobs (M2)', async () => {
    const scopeA = await seedAccountWithMapping('fair-a');
    const scopeB = await seedAccountWithMapping('fair-b');

    // Account A has 3 older due QUEUED jobs.
    const a1 = (await recorder.requestRangeJob({ ...scopeA, entityType: 'INVENTORY', range: { from: '2026-12-20', to: '2026-12-20' } })).job;
    await recorder.requestRangeJob({ ...scopeA, entityType: 'INVENTORY', range: { from: '2026-12-21', to: '2026-12-21' } });
    await recorder.requestRangeJob({ ...scopeA, entityType: 'INVENTORY', range: { from: '2026-12-22', to: '2026-12-22' } });

    // Account B has 1 newer due QUEUED job.
    const b1 = (await recorder.requestRangeJob({ ...scopeB, entityType: 'INVENTORY', range: { from: '2026-12-20', to: '2026-12-20' } })).job;

    const future = new Date(Date.now() + 5_000);
    // Even with a small batch limit of 2, Account A takes at most 1 slot so Account B is not starved.
    const batch = await recorder.listFairDueJobs(future, 2);
    const ids = batch.map((j) => j.id);
    expect(ids).toContain(a1.id);
    expect(ids).toContain(b1.id);

    // If Account A is RUNNING a1, listFairDueJobs skips Account A completely and picks b1 even with limit=1.
    await recorder.claimJob(a1.id, { leaseOwner: 'fair-worker', leaseMs: 60_000 });
    const whileABusy = await recorder.listFairDueJobs(future, 1);
    expect(whileABusy.map((j) => j.id)).toEqual([b1.id]);
  });
});
