process.env.DATABASE_URL =
  process.env.DATABASE_URL ||
  'postgresql://mint_user:mint_dev_password@localhost:5432/mint_ota_db?schema=public';

import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { GlobalHttpExceptionFilter } from '../src/common/filters/http-exception.filter';
import { OtaAdapterError } from '../src/ota/adapters/core/ota-adapter-error';
import { OtaSyncRecorderService, RangeJobInput } from '../src/ota/ota-sync-recorder.service';
import { PrismaService } from '../src/prisma/prisma.service';

// Phase 8F Stage B: range jobs, leased claims, fencing and lease recovery in the sync
// recorder, against a real PostgreSQL database. No queue, worker or provider is
// involved; every attempt outcome below is supplied by the test.

describe('Phase 8F OTA sync recorder (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let recorder: OtaSyncRecorderService;

  const suffix = Date.now().toString();
  const tenantIds: string[] = [];
  let tenantA = '';
  let tenantB = '';
  let propertyA = '';
  let propertyB = '';
  let accountA1 = '';
  let accountA2 = '';
  let accountB = '';
  // Each test uses its own month so their idempotency keys never collide.
  let monthSeq = 0;
  const nextMonth = () => {
    monthSeq += 1;
    const year = 2028 + Math.floor((monthSeq - 1) / 12);
    const month = String(((monthSeq - 1) % 12) + 1).padStart(2, '0');
    const last = new Date(Date.UTC(year, Number(month), 0)).getUTCDate();
    return { from: `${year}-${month}-01`, to: `${year}-${month}-${last}` };
  };

  const api = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const scope = (accountId = accountA1) => ({ tenantId: tenantA, propertyId: propertyA, accountId });
  const rangeInput = (range: { from: string; to: string }, accountId = accountA1): RangeJobInput => ({
    ...scope(accountId),
    entityType: 'INVENTORY',
    range,
  });
  const lease = (leaseOwner = 'worker-1', leaseMs = 300_000, now?: Date) => ({ leaseOwner, leaseMs, now });
  const succeeded = { kind: 'SUCCEEDED' as const };
  const later = (ms: number) => new Date(Date.now() + ms);

  async function registerTenant(label: string) {
    const res = await api()
      .post('/api/v1/auth/register-hotel')
      .send({
        tenantName: `OTA Sync ${label} ${suffix}`,
        fullName: `Owner ${label}`,
        email: `ota-p8f-owner-${label.toLowerCase()}-${suffix}@mint-test.local`,
        password: `StrongPass${label}#2026`,
        propertyName: `Sync Resort ${label}`,
        propertyType: 'HOTEL',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
        countryCode: 'IN',
        city: 'Goa',
      })
      .expect(201);
    tenantIds.push(res.body.user.tenantId);
    return {
      token: res.body.accessToken as string,
      tenantId: res.body.user.tenantId as string,
      propertyId: res.body.user.propertyIds[0] as string,
    };
  }

  async function account(token: string, propertyId: string, providerCode: string, externalPropertyId: string) {
    const res = await api()
      .post(`/api/v1/properties/${propertyId}/ota/accounts`)
      .set(auth(token))
      .send({ providerCode, externalPropertyId, credentials: { apiKey: `p8f-fake-${suffix}` } })
      .expect(201);
    return res.body.id as string;
  }

  async function history(jobId: string) {
    return prisma.otaSyncHistory.findMany({ where: { jobId }, orderBy: { attemptCount: 'asc' } });
  }

  async function job(jobId: string) {
    return prisma.otaSyncJob.findUniqueOrThrow({ where: { id: jobId } });
  }

  /** Claims a freshly requested job, failing the test if the claim is refused. */
  async function requestAndClaim(range = nextMonth(), owner = 'worker-1', leaseMs = 300_000, accountId = accountA1) {
    const { job: queued } = await recorder.requestRangeJob(rangeInput(range, accountId));
    const result = await recorder.claimJob(queued.id, lease(owner, leaseMs));
    if (!result.claimed) throw new Error(`claim refused: ${result.reason}`);
    return result.job;
  }

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleFixture.createNestApplication();
    app.use(cookieParser());
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    app.useGlobalFilters(new GlobalHttpExceptionFilter());
    await app.init();
    prisma = app.get(PrismaService);
    recorder = app.get(OtaSyncRecorderService);

    const a = await registerTenant('A');
    tenantA = a.tenantId;
    propertyA = a.propertyId;
    const b = await registerTenant('B');
    tenantB = b.tenantId;
    propertyB = b.propertyId;
    accountA1 = await account(a.token, propertyA, 'BOOKING_COM', `bcom-${suffix}`);
    accountA2 = await account(a.token, propertyA, 'AGODA', `agoda-${suffix}`);
    accountB = await account(b.token, propertyB, 'BOOKING_COM', `bcom-b-${suffix}`);
  });

  afterAll(async () => {
    // Deletes only the tenants this suite created.
    await prisma.$transaction(async (tx) => {
      await tx.otaSyncHistory.deleteMany({ where: { tenantId: { in: tenantIds } } });
      await tx.otaSyncJob.deleteMany({ where: { tenantId: { in: tenantIds } } });
      await tx.otaChannelAccount.deleteMany({ where: { tenantId: { in: tenantIds } } });
      await tx.tenant.deleteMany({ where: { id: { in: tenantIds } } });
    });
    await app.close();
  });

  describe('database constraints added by the Stage B migration', () => {
    const violates = (jobId: string, setSql: string, constraint: string) =>
      expect(prisma.$executeRawUnsafe(`UPDATE "ota_sync_jobs" SET ${setSql} WHERE "id" = $1::uuid`, jobId)).rejects.toThrow(
        constraint,
      );

    it('rejects half-set, reversed and over-long ranges', async () => {
      const { job: queued } = await recorder.requestRangeJob(rangeInput(nextMonth()));
      await violates(queued.id, `"rangeEnd" = NULL`, 'chk_ota_sync_job_range');
      await violates(queued.id, `"rangeEnd" = "rangeStart" - 1`, 'chk_ota_sync_job_range');
      await violates(queued.id, `"rangeEnd" = "rangeStart" + 366`, 'chk_ota_sync_job_range');
    });

    it('rejects out-of-range attempt values', async () => {
      const { job: queued } = await recorder.requestRangeJob(rangeInput(nextMonth()));
      await violates(queued.id, `"maxAttempts" = 11`, 'chk_ota_sync_job_attempts');
      await violates(queued.id, `"maxAttempts" = 0`, 'chk_ota_sync_job_attempts');
      await violates(queued.id, `"attemptCount" = -1`, 'chk_ota_sync_job_attempts');
      await violates(queued.id, `"attemptCount" = "maxAttempts" + 1`, 'chk_ota_sync_job_attempts');
    });

    it('allows a lease only as a complete pair on a RUNNING job', async () => {
      const { job: queued } = await recorder.requestRangeJob(rangeInput(nextMonth()));
      await violates(queued.id, `"leaseOwner" = 'w', "leaseExpiresAt" = now()`, 'chk_ota_sync_job_lease');
      const running = await recorder.claimJob(queued.id, lease());
      expect(running.claimed).toBe(true);
      await violates(queued.id, `"leaseOwner" = NULL`, 'chk_ota_sync_job_lease');
      await violates(queued.id, `"leaseExpiresAt" = NULL`, 'chk_ota_sync_job_lease');
      await violates(queued.id, `"leaseOwner" = '   '`, 'chk_ota_sync_job_lease');
      await violates(queued.id, `"status" = 'SUCCEEDED'`, 'chk_ota_sync_job_lease');
      await recorder.completeAttempt(tenantA, queued.id, succeeded);
    });
  });

  describe('requestRangeJob', () => {
    it('stores the range and merges repeat requests into the QUEUED job', async () => {
      const range = nextMonth();
      const first = await recorder.requestRangeJob(rangeInput(range));
      expect(first.duplicate).toBe(false);
      expect(first.job).toMatchObject({ status: 'QUEUED', direction: 'OUTBOUND', entityType: 'INVENTORY', attemptCount: 0 });
      expect(first.job.rangeStart?.toISOString().slice(0, 10)).toBe(range.from);
      expect(first.job.rangeEnd?.toISOString().slice(0, 10)).toBe(range.to);
      expect(first.job.leaseOwner).toBeNull();
      expect(first.job.leaseExpiresAt).toBeNull();
      expect(first.job.idempotencyKey).toMatch(/^ota:v2:[0-9a-f]{64}:g0$/);

      const again = await recorder.requestRangeJob(rangeInput(range));
      expect(again).toMatchObject({ duplicate: true, job: { id: first.job.id } });
    });

    it('never merges into a RUNNING job, and allows a new job after a terminal one', async () => {
      const range = nextMonth();
      const first = await recorder.requestRangeJob(rangeInput(range));
      const claim = await recorder.claimJob(first.job.id, lease());
      expect(claim.claimed).toBe(true);

      const whileRunning = await recorder.requestRangeJob(rangeInput(range));
      expect(whileRunning.duplicate).toBe(false);
      expect(whileRunning.job.id).not.toBe(first.job.id);
      expect(whileRunning.job.idempotencyKey).toMatch(/:g1$/);
      // A further request merges into that new QUEUED job, not the RUNNING one.
      expect(await recorder.requestRangeJob(rangeInput(range))).toMatchObject({
        duplicate: true,
        job: { id: whileRunning.job.id },
      });

      await recorder.completeAttempt(tenantA, first.job.id, succeeded);
      const second = await recorder.claimJob(whileRunning.job.id, lease());
      expect(second.claimed).toBe(true);
      await recorder.completeAttempt(tenantA, whileRunning.job.id, succeeded);

      const afterTerminal = await recorder.requestRangeJob(rangeInput(range));
      expect(afterTerminal.duplicate).toBe(false);
      expect(afterTerminal.job.idempotencyKey).toMatch(/:g2$/);
    });

    it('creates exactly one job for concurrent identical requests', async () => {
      const range = nextMonth();
      const results = await Promise.all(Array.from({ length: 8 }, () => recorder.requestRangeJob(rangeInput(range))));
      const ids = new Set(results.map((r) => r.job.id));
      expect(ids.size).toBe(1);
      expect(results.filter((r) => !r.duplicate)).toHaveLength(1);
      const [id] = [...ids];
      const stored = await prisma.otaSyncJob.count({ where: { tenantId: tenantA, rangeStart: new Date(`${range.from}T00:00:00Z`) } });
      expect(stored).toBe(1);
      expect((await job(id)).status).toBe('QUEUED');
    });

    it('keeps different ranges, accounts and tenants apart', async () => {
      const range = nextMonth();
      const a1 = await recorder.requestRangeJob(rangeInput(range));
      const a2 = await recorder.requestRangeJob(rangeInput(range, accountA2));
      const b = await recorder.requestRangeJob({
        tenantId: tenantB,
        propertyId: propertyB,
        accountId: accountB,
        entityType: 'INVENTORY',
        range,
      });
      const shorter = await recorder.requestRangeJob(rangeInput({ from: range.from, to: `${range.from.slice(0, 8)}15` }));
      expect(new Set([a1.job.id, a2.job.id, b.job.id, shorter.job.id]).size).toBe(4);
      expect(b.job.tenantId).toBe(tenantB);
    });

    it('rejects invalid ranges, non-inventory entities and bad attempt limits', async () => {
      for (const range of [
        { from: '2028-02-30', to: '2028-03-01' },
        { from: '2028-03-02', to: '2028-03-01' },
        { from: '2028-01-01', to: '2029-01-02' },
        { from: '20280101', to: '2028-01-02' },
      ]) {
        await expect(recorder.requestRangeJob(rangeInput(range))).rejects.toMatchObject({ code: 'OTA_SYNC_INVALID_RANGE' });
      }
      await expect(
        recorder.requestRangeJob({ ...rangeInput(nextMonth()), entityType: 'RATE' as unknown as 'INVENTORY' }),
      ).rejects.toMatchObject({ code: 'OTA_SYNC_ENTITY_NOT_ALLOWED' });
      for (const maxAttempts of [0, 11, 1.5]) {
        await expect(recorder.requestRangeJob({ ...rangeInput(nextMonth()), maxAttempts })).rejects.toMatchObject({
          code: 'OTA_SYNC_INVALID_MAX_ATTEMPTS',
        });
      }
    });

    it('enforces tenant/property/account scope, suspension and inactive properties', async () => {
      await expect(
        recorder.requestRangeJob({ ...rangeInput(nextMonth()), tenantId: tenantB }),
      ).rejects.toMatchObject({ code: 'OTA_SYNC_ACCOUNT_SCOPE' });
      await expect(
        recorder.requestRangeJob({ ...rangeInput(nextMonth()), accountId: accountB }),
      ).rejects.toMatchObject({ code: 'OTA_SYNC_ACCOUNT_SCOPE' });

      const { status } = await prisma.tenant.findUniqueOrThrow({ where: { id: tenantA }, select: { status: true } });
      await prisma.tenant.update({ where: { id: tenantA }, data: { status: 'SUSPENDED' } });
      try {
        await expect(recorder.requestRangeJob(rangeInput(nextMonth()))).rejects.toMatchObject({
          code: 'OTA_SYNC_TENANT_SUSPENDED',
        });
      } finally {
        await prisma.tenant.update({ where: { id: tenantA }, data: { status } });
      }

      await prisma.property.update({ where: { id: propertyA }, data: { isActive: false } });
      try {
        await expect(recorder.requestRangeJob(rangeInput(nextMonth()))).rejects.toMatchObject({
          code: 'OTA_SYNC_PROPERTY_INACTIVE',
        });
      } finally {
        await prisma.property.update({ where: { id: propertyA }, data: { isActive: true } });
      }
    });
  });

  describe('claimJob', () => {
    it('claims a due QUEUED job with a lease and refuses it a second time', async () => {
      const { job: queued } = await recorder.requestRangeJob(rangeInput(nextMonth()));
      const now = later(1_000);
      const result = await recorder.claimJob(queued.id, lease('worker-a', 300_000, now));
      expect(result.claimed).toBe(true);
      if (!result.claimed) return;
      expect(result.job).toMatchObject({ status: 'RUNNING', attemptCount: 1, leaseOwner: 'worker-a' });
      expect(result.job.lastAttemptAt?.getTime()).toBe(now.getTime());
      expect(result.job.leaseExpiresAt?.getTime()).toBe(now.getTime() + 300_000);

      expect(await recorder.claimJob(queued.id, lease('worker-b'))).toEqual({ claimed: false, reason: 'NOT_QUEUED' });
      await recorder.completeAttempt(tenantA, queued.id, succeeded);
    });

    it('refuses jobs that are not due, unknown ids and invalid leases', async () => {
      const { job: queued } = await recorder.requestRangeJob(rangeInput(nextMonth()));
      expect(await recorder.claimJob(queued.id, lease('w', 300_000, new Date(Date.now() - 60_000)))).toEqual({
        claimed: false,
        reason: 'NOT_DUE',
      });
      expect((await job(queued.id)).status).toBe('QUEUED');
      expect(await recorder.claimJob('00000000-0000-4000-8000-000000000000', lease())).toEqual({
        claimed: false,
        reason: 'NOT_FOUND',
      });
      for (const bad of [lease(''), lease('   '), lease('x'.repeat(101)), lease('w', 999), lease('w', 3_600_001), lease('w', 1.5)]) {
        await expect(recorder.claimJob(queued.id, bad)).rejects.toMatchObject({ code: 'OTA_SYNC_INVALID_LEASE' });
      }
      expect((await job(queued.id)).status).toBe('QUEUED');
    });

    it('dead-letters a QUEUED job whose attempts are already exhausted', async () => {
      const { job: queued } = await recorder.requestRangeJob({ ...rangeInput(nextMonth()), maxAttempts: 2 });
      await prisma.otaSyncJob.update({ where: { id: queued.id }, data: { attemptCount: 2 } });
      expect(await recorder.claimJob(queued.id, lease())).toEqual({ claimed: false, reason: 'ATTEMPTS_EXHAUSTED' });
      expect(await job(queued.id)).toMatchObject({
        status: 'DEAD_LETTERED',
        nextAttemptAt: null,
        lastErrorCode: 'OTA_SYNC_ATTEMPTS_EXHAUSTED',
        leaseOwner: null,
      });
    });

    it('runs at most one job per account at a time', async () => {
      const running = await requestAndClaim();
      const { job: other } = await recorder.requestRangeJob(rangeInput(nextMonth()));
      expect(await recorder.claimJob(other.id, lease('worker-2'))).toEqual({ claimed: false, reason: 'ACCOUNT_BUSY' });
      expect((await job(other.id)).status).toBe('QUEUED');

      // Another account of the same property is not blocked.
      const otherAccount = await requestAndClaim(nextMonth(), 'worker-3', 300_000, accountA2);
      expect(otherAccount.status).toBe('RUNNING');

      await recorder.completeAttempt(tenantA, running.id, succeeded);
      expect((await recorder.claimJob(other.id, lease('worker-2'))).claimed).toBe(true);
      await recorder.completeAttempt(tenantA, other.id, succeeded);
      await recorder.completeAttempt(tenantA, otherAccount.id, succeeded);
    });

    it('serializes concurrent claims: one winner for one job, one winner per account', async () => {
      const { job: queued } = await recorder.requestRangeJob(rangeInput(nextMonth()));
      const same = await Promise.all(Array.from({ length: 6 }, (_, i) => recorder.claimJob(queued.id, lease(`w-${i}`))));
      expect(same.filter((r) => r.claimed)).toHaveLength(1);
      expect((await job(queued.id)).attemptCount).toBe(1);
      await recorder.completeAttempt(tenantA, queued.id, succeeded);

      const jobs = await Promise.all(Array.from({ length: 4 }, () => recorder.requestRangeJob(rangeInput(nextMonth()))));
      const claims = await Promise.all(jobs.map(({ job: j }, i) => recorder.claimJob(j.id, lease(`w-${i}`))));
      expect(claims.filter((r) => r.claimed)).toHaveLength(1);
      expect(claims.filter((r) => !r.claimed).map((r) => (r.claimed ? null : r.reason))).toEqual([
        'ACCOUNT_BUSY',
        'ACCOUNT_BUSY',
        'ACCOUNT_BUSY',
      ]);
      expect(await prisma.otaSyncJob.count({ where: { accountId: accountA1, status: 'RUNNING' } })).toBe(1);
      const winner = claims.find((r) => r.claimed);
      if (winner?.claimed) await recorder.completeAttempt(tenantA, winner.job.id, succeeded);
      for (const { job: j } of jobs) {
        if ((await job(j.id)).status === 'QUEUED') {
          await prisma.otaSyncJob.update({ where: { id: j.id }, data: { status: 'CANCELLED', nextAttemptAt: null } });
        }
      }
    });
  });

  describe('fenced completion, cancellation and lease recovery', () => {
    it('clears the lease on success and on failure, with one history row each', async () => {
      const ok = await requestAndClaim();
      const done = await recorder.completeAttempt(tenantA, ok.id, succeeded, {}, { attemptCount: 1, leaseOwner: 'worker-1' });
      expect(done).toMatchObject({ status: 'SUCCEEDED', leaseOwner: null, leaseExpiresAt: null, nextAttemptAt: null });
      expect((await history(ok.id)).map((h) => h.status)).toEqual(['SUCCEEDED']);

      const bad = await requestAndClaim();
      const failed = await recorder.completeAttempt(
        tenantA,
        bad.id,
        { kind: 'FAILED', error: new OtaAdapterError('VALIDATION', 'Rejected by the simulated test outcome') },
        {},
        { attemptCount: 1, leaseOwner: 'worker-1' },
      );
      expect(failed).toMatchObject({ status: 'FAILED', leaseOwner: null, leaseExpiresAt: null });

      const retry = await requestAndClaim();
      const queuedAgain = await recorder.completeAttempt(
        tenantA,
        retry.id,
        { kind: 'FAILED', error: new OtaAdapterError('TRANSIENT', 'Simulated transient outcome') },
        {},
        { attemptCount: 1, leaseOwner: 'worker-1' },
      );
      expect(queuedAgain).toMatchObject({ status: 'QUEUED', leaseOwner: null, leaseExpiresAt: null });
      expect(queuedAgain.nextAttemptAt!.getTime()).toBeGreaterThan(Date.now());
      // Not due yet, so it cannot be claimed early.
      expect(await recorder.claimJob(retry.id, lease())).toEqual({ claimed: false, reason: 'NOT_DUE' });
      await prisma.otaSyncJob.update({ where: { id: retry.id }, data: { status: 'CANCELLED', nextAttemptAt: null } });
    });

    it('the 8E call without a fence still completes a leased job and clears the lease', async () => {
      const claimed = await requestAndClaim();
      const done = await recorder.completeAttempt(tenantA, claimed.id, succeeded);
      expect(done).toMatchObject({ status: 'SUCCEEDED', leaseOwner: null, leaseExpiresAt: null });
    });

    it('refuses completion with a wrong fence or from another tenant', async () => {
      const claimed = await requestAndClaim();
      for (const fence of [
        { attemptCount: 2, leaseOwner: 'worker-1' },
        { attemptCount: 1, leaseOwner: 'worker-x' },
      ]) {
        await expect(recorder.completeAttempt(tenantA, claimed.id, succeeded, {}, fence)).rejects.toMatchObject({
          code: 'OTA_SYNC_JOB_NOT_RUNNING',
        });
      }
      await expect(recorder.completeAttempt(tenantB, claimed.id, succeeded)).rejects.toMatchObject({
        code: 'OTA_SYNC_JOB_NOT_RUNNING',
      });
      expect(await job(claimed.id)).toMatchObject({ status: 'RUNNING', leaseOwner: 'worker-1' });
      expect(await history(claimed.id)).toHaveLength(0);
      await recorder.completeAttempt(tenantA, claimed.id, succeeded, {}, { attemptCount: 1, leaseOwner: 'worker-1' });
    });

    it('cancels a claimed attempt, records why, and clears the lease', async () => {
      const claimed = await requestAndClaim();
      const reason = { code: 'ota tenant suspended', message: 'Tenant suspended after request; contact ops@example.com' };
      await expect(
        recorder.cancelAttempt(tenantA, claimed.id, { attemptCount: 1, leaseOwner: 'other' }, reason),
      ).rejects.toMatchObject({ code: 'OTA_SYNC_JOB_NOT_RUNNING' });

      const cancelled = await recorder.cancelAttempt(tenantA, claimed.id, { attemptCount: 1, leaseOwner: 'worker-1' }, reason);
      expect(cancelled).toMatchObject({
        status: 'CANCELLED',
        nextAttemptAt: null,
        leaseOwner: null,
        leaseExpiresAt: null,
        lastErrorCode: 'OTA_TENANT_SUSPENDED',
      });
      const rows = await history(claimed.id);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ status: 'CANCELLED', attemptCount: 1, errorCode: 'OTA_TENANT_SUSPENDED' });
      expect(rows[0].errorMessage).not.toContain('ops@example.com');
      expect(await recorder.claimJob(claimed.id, lease())).toEqual({ claimed: false, reason: 'NOT_QUEUED' });
    });

    it('recovers an expired lease as a transient failure and requeues it', async () => {
      const claimed = await requestAndClaim(nextMonth(), 'crashed-worker', 1_000);
      expect(await recorder.recoverExpiredLease(claimed.id)).toBeNull(); // lease still valid

      const now = later(5_000);
      const expiredIds = await recorder.listExpiredLeases(now, 1_000);
      expect(expiredIds).toContain(claimed.id);

      const recovered = await recorder.recoverExpiredLease(claimed.id, { now });
      expect(recovered).toMatchObject({
        status: 'QUEUED',
        attemptCount: 1,
        leaseOwner: null,
        leaseExpiresAt: null,
        lastErrorCode: 'OTA_WORKER_LEASE_EXPIRED',
      });
      expect(recovered!.nextAttemptAt!.getTime()).toBeGreaterThan(now.getTime());
      expect(await history(claimed.id)).toEqual([
        expect.objectContaining({ status: 'FAILED', attemptCount: 1, errorCode: 'OTA_WORKER_LEASE_EXPIRED' }),
      ]);
      // A second reaper pass finds nothing to do.
      expect(await recorder.recoverExpiredLease(claimed.id, { now })).toBeNull();
      expect(await recorder.listExpiredLeases(now, 1_000)).not.toContain(claimed.id);

      // The stale worker cannot complete; a new claim (attempt 2) can.
      await expect(
        recorder.completeAttempt(tenantA, claimed.id, succeeded, {}, { attemptCount: 1, leaseOwner: 'crashed-worker' }),
      ).rejects.toMatchObject({ code: 'OTA_SYNC_JOB_NOT_RUNNING' });
      const due = later(3_600_000);
      const reclaimed = await recorder.claimJob(claimed.id, lease('worker-2', 300_000, due));
      expect(reclaimed).toMatchObject({ claimed: true, job: { attemptCount: 2, leaseOwner: 'worker-2' } });

      // The zombie still cannot overwrite attempt 2, even after it was re-claimed.
      await expect(
        recorder.completeAttempt(tenantA, claimed.id, succeeded, {}, { attemptCount: 1, leaseOwner: 'crashed-worker' }),
      ).rejects.toMatchObject({ code: 'OTA_SYNC_JOB_NOT_RUNNING' });
      expect(await job(claimed.id)).toMatchObject({ status: 'RUNNING', attemptCount: 2, leaseOwner: 'worker-2' });

      const done = await recorder.completeAttempt(tenantA, claimed.id, succeeded, {}, { attemptCount: 2, leaseOwner: 'worker-2' });
      expect(done).toMatchObject({ status: 'SUCCEEDED', leaseOwner: null });
      expect((await history(claimed.id)).map((h) => [h.attemptCount, h.status])).toEqual([
        [1, 'FAILED'],
        [2, 'SUCCEEDED'],
      ]);
    });

    it('dead-letters a recovered job that has no attempts left', async () => {
      const { job: queued } = await recorder.requestRangeJob({ ...rangeInput(nextMonth()), maxAttempts: 1 });
      expect((await recorder.claimJob(queued.id, lease('w', 1_000))).claimed).toBe(true);
      const recovered = await recorder.recoverExpiredLease(queued.id, { now: later(5_000) });
      expect(recovered).toMatchObject({
        status: 'DEAD_LETTERED',
        nextAttemptAt: null,
        leaseOwner: null,
        leaseExpiresAt: null,
      });
      expect((await history(queued.id)).map((h) => h.status)).toEqual(['DEAD_LETTERED']);
    });

    it('lists due QUEUED jobs for the relay and skips future ones', async () => {
      const { job: due } = await recorder.requestRangeJob(rangeInput(nextMonth()));
      const { job: future } = await recorder.requestRangeJob(rangeInput(nextMonth()));
      await prisma.otaSyncJob.update({ where: { id: future.id }, data: { nextAttemptAt: later(600_000) } });
      const listed = (await recorder.listDueJobs(later(1_000), 10_000)).map((j) => j.id);
      expect(listed).toContain(due.id);
      expect(listed).not.toContain(future.id);
      for (const id of [due.id, future.id]) {
        await prisma.otaSyncJob.update({ where: { id }, data: { status: 'CANCELLED', nextAttemptAt: null } });
      }
    });
  });

  it('never touched OTA account health fields', async () => {
    const accounts = await prisma.otaChannelAccount.findMany({
      where: { id: { in: [accountA1, accountA2, accountB] } },
      select: { lastHealthCheckAt: true, lastSuccessfulSyncAt: true, lastErrorCode: true },
    });
    expect(accounts).toHaveLength(3);
    for (const a of accounts) {
      expect(a).toEqual({ lastHealthCheckAt: null, lastSuccessfulSyncAt: null, lastErrorCode: null });
    }
  });
});
