process.env.DATABASE_URL =
  process.env.DATABASE_URL ||
  'postgresql://mint_user:mint_dev_password@localhost:5432/mint_ota_db?schema=public';

import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import http from 'http';
import https from 'https';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { GlobalHttpExceptionFilter } from '../src/common/filters/http-exception.filter';
import { NoNetworkHttpTransport } from '../src/ota/adapters/core/http-transport';
import { OtaAdapterError, runAdapterCall } from '../src/ota/adapters/core/ota-adapter-error';
import { AdapterContext, CAPABILITY_NAMES } from '../src/ota/adapters/core/ota-channel-adapter';
import { OtaAdapterRegistry } from '../src/ota/adapters/ota-adapter-registry';
import { MockOtaAdapter } from '../src/ota/adapters/testing/mock-ota.adapter';
import { OtaCredentialAccessService } from '../src/ota/ota-credential-access.service';
import { OtaMappingResolverService } from '../src/ota/ota-mapping-resolver.service';
import { summarizeAvailability, summarizeRates } from '../src/ota/ota-sync-payload';
import { outcomeFromPushResult, OtaSyncRecorderService } from '../src/ota/ota-sync-recorder.service';
import { PrismaService } from '../src/prisma/prisma.service';

// Phase 8E: adapter framework against a real PostgreSQL database and the real
// AppModule wiring. Every adapter result in this file comes from the TEST-ONLY mock
// adapter and is simulated; no OTA provider is contacted.

describe('Phase 8E OTA adapter framework (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let registry: OtaAdapterRegistry;
  let credentialAccess: OtaCredentialAccessService;
  let resolver: OtaMappingResolverService;
  let recorder: OtaSyncRecorderService;

  const suffix = Date.now().toString();
  const SECRET = `p8e-fake-credential-${suffix}`;
  const tenantIds: string[] = [];
  let tokenA = '';
  let tokenB = '';
  let tenantA = '';
  let tenantB = '';
  let propertyA1 = '';
  let propertyA2 = '';
  let propertyB = '';
  let accountA1 = '';
  let accountB = '';
  const rt: Record<string, string> = {};
  const rp: Record<string, string> = {};
  const range = { from: '2027-03-01', to: '2027-03-03' };

  const networkSpies: jest.SpyInstance[] = [];

  const api = () => request(app.getHttpServer());
  const base = (propertyId: string) => `/api/v1/properties/${propertyId}`;
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const scopeA1 = () => ({ tenantId: tenantA, propertyId: propertyA1, accountId: accountA1 });

  async function registerTenant(label: string) {
    const res = await api()
      .post('/api/v1/auth/register-hotel')
      .send({
        tenantName: `OTA Adapter ${label} ${suffix}`,
        fullName: `Owner ${label}`,
        email: `ota-p8e-owner-${label.toLowerCase()}-${suffix}@mint-test.local`,
        password: `StrongPass${label}#2026`,
        propertyName: `Adapter Resort ${label}`,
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

  async function roomType(token: string, propertyId: string, code: string) {
    const res = await api()
      .post(`${base(propertyId)}/room-types`)
      .set(auth(token))
      .send({ code, name: `Room ${code}`, totalPhysicalRooms: 5, defaultBaseRate: 4000 })
      .expect(201);
    return res.body.id as string;
  }

  async function ratePlan(token: string, propertyId: string, code: string, roomTypeId?: string) {
    const res = await api()
      .post(`${base(propertyId)}/rate-plans`)
      .set(auth(token))
      .send({ code, name: `Plan ${code}`, mealPlan: 'ROOM_ONLY', ...(roomTypeId ? { roomTypeId } : {}) })
      .expect(201);
    return res.body.id as string;
  }

  async function account(token: string, propertyId: string, providerCode: string, externalPropertyId: string) {
    const res = await api()
      .post(`${base(propertyId)}/ota/accounts`)
      .set(auth(token))
      .send({ providerCode, externalPropertyId, credentials: { apiKey: SECRET } })
      .expect(201);
    const id = res.body.id as string;
    await api().post(`${base(propertyId)}/ota/accounts/${id}/activate`).set(auth(token)).expect(201);
    return id;
  }

  function context(adapterProvider = 'BOOKING_COM'): Omit<AdapterContext, 'credentials'> {
    return {
      tenantId: tenantA,
      propertyId: propertyA1,
      accountId: accountA1,
      providerCode: adapterProvider as AdapterContext['providerCode'],
      externalPropertyId: `bcom-${suffix}`,
      correlationId: `corr-${suffix}`,
      transport: new NoNetworkHttpTransport(),
    };
  }

  async function accountHealth(id: string) {
    return prisma.otaChannelAccount.findUniqueOrThrow({
      where: { id },
      select: { status: true, lastHealthCheckAt: true, lastSuccessfulSyncAt: true, lastErrorCode: true, updatedAt: true },
    });
  }

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleFixture.createNestApplication();
    app.use(cookieParser());
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
        transformOptions: { enableImplicitConversion: true },
      }),
    );
    app.useGlobalFilters(new GlobalHttpExceptionFilter());
    await app.init();
    prisma = app.get(PrismaService);
    registry = app.get(OtaAdapterRegistry);
    credentialAccess = app.get(OtaCredentialAccessService);
    resolver = app.get(OtaMappingResolverService);
    recorder = app.get(OtaSyncRecorderService);

    const a = await registerTenant('A');
    tokenA = a.token;
    tenantA = a.tenantId;
    propertyA1 = a.propertyId;
    const b = await registerTenant('B');
    tokenB = b.token;
    tenantB = b.tenantId;
    propertyB = b.propertyId;
    const second = await api()
      .post('/api/v1/properties')
      .set(auth(tokenA))
      .send({ name: 'Adapter Second', propertyType: 'HOTEL', timezone: 'Asia/Kolkata', currency: 'INR', countryCode: 'IN', city: 'Pune' })
      .expect(201);
    propertyA2 = second.body.id;

    rt.DLX = await roomType(tokenA, propertyA1, 'DLX');
    rt.STE = await roomType(tokenA, propertyA1, 'STE');
    rt.OLD = await roomType(tokenA, propertyA1, 'OLD');
    rt.B = await roomType(tokenB, propertyB, 'DLX');
    rp.BAR = await ratePlan(tokenA, propertyA1, 'BAR');
    rp.NRF = await ratePlan(tokenA, propertyA1, 'NRF', rt.DLX);

    accountA1 = await account(tokenA, propertyA1, 'BOOKING_COM', `bcom-${suffix}`);
    accountB = await account(tokenB, propertyB, 'BOOKING_COM', `bcom-b-${suffix}`);

    const room = (roomTypeId: string, externalRoomId: string) =>
      api()
        .put(`${base(propertyA1)}/ota/accounts/${accountA1}/room-mappings/${roomTypeId}`)
        .set(auth(tokenA))
        .send({ externalRoomId })
        .expect(200);
    await room(rt.DLX, `EXT-DLX-${suffix}`);
    await room(rt.STE, `EXT-STE-${suffix}`);
    await room(rt.OLD, `EXT-OLD-${suffix}`);
    await api()
      .post(`${base(propertyA1)}/ota/accounts/${accountA1}/room-mappings/${rt.STE}/deactivate`)
      .set(auth(tokenA))
      .expect(201);
    await api().patch(`${base(propertyA1)}/room-types/${rt.OLD}`).set(auth(tokenA)).send({ isActive: false }).expect(200);

    const plan = (ratePlanId: string, externalRatePlanId: string) =>
      api()
        .put(`${base(propertyA1)}/ota/accounts/${accountA1}/room-mappings/${rt.DLX}/rate-plan-mappings/${ratePlanId}`)
        .set(auth(tokenA))
        .send({ externalRatePlanId })
        .expect(200);
    await plan(rp.BAR, `EXT-BAR-${suffix}`);
    await plan(rp.NRF, `EXT-NRF-${suffix}`);
    await api()
      .post(`${base(propertyA1)}/ota/accounts/${accountA1}/room-mappings/${rt.DLX}/rate-plan-mappings/${rp.NRF}/deactivate`)
      .set(auth(tokenA))
      .expect(201);

    for (const roomTypeId of [rt.DLX, rt.STE]) {
      await api()
        .put(`${base(propertyA1)}/inventory/bulk`)
        .set(auth(tokenA))
        .send({ roomTypeId, fromDate: range.from, toDate: range.to, totalRooms: 4, minimumStay: 2 })
        .expect(200);
    }
    await api()
      .put(`${base(propertyA1)}/rates/bulk`)
      .set(auth(tokenA))
      .send({ roomTypeId: rt.DLX, ratePlanId: rp.BAR, fromDate: range.from, toDate: range.to, baseRate: 4500 })
      .expect(200);
    await api()
      .put(`${base(propertyA1)}/rates/day`)
      .set(auth(tokenA))
      .send({ roomTypeId: rt.DLX, ratePlanId: rp.BAR, rateDate: '2027-03-02', baseRate: 4500, isActive: false })
      .expect(200);

    // From here on, any outbound HTTP attempt fails the suite.
    networkSpies.push(
      jest.spyOn(globalThis, 'fetch').mockImplementation(() => {
        throw new Error('Unexpected outbound fetch in Phase 8E e2e');
      }),
      jest.spyOn(https, 'request'),
      jest.spyOn(http, 'request'),
    );
  });

  afterAll(async () => {
    networkSpies.forEach((s) => s.mockRestore());
    // Deletes only the tenants this suite created.
    await prisma.$transaction(async (tx) => {
      await tx.otaSyncHistory.deleteMany({ where: { tenantId: { in: tenantIds } } });
      await tx.otaSyncJob.deleteMany({ where: { tenantId: { in: tenantIds } } });
      await tx.otaChannelAccount.deleteMany({ where: { tenantId: { in: tenantIds } } });
      await tx.tenant.deleteMany({ where: { id: { in: tenantIds } } });
    });
    await app.close();
  });

  it('wires a registry with only the six NOT_IMPLEMENTED placeholders', () => {
    const descriptors = registry.list();
    expect(descriptors).toHaveLength(6);
    for (const d of descriptors) {
      expect(d.integrationStatus).toBe('NOT_IMPLEMENTED');
      expect(d.allowedHosts).toEqual([]);
      const adapter = registry.get(d.adapterId);
      for (const cap of CAPABILITY_NAMES) {
        expect(() => registry.requireCapability(adapter, cap)).toThrow(
          expect.objectContaining({ code: 'OTA_CAPABILITY_NOT_SUPPORTED' }),
        );
      }
    }
    expect(descriptors.some((d) => d.integrationStatus === 'TEST_ONLY')).toBe(false);
  });

  it('keeps the 8C.3 syncReadiness API response unchanged after the extraction', async () => {
    const ready = await api()
      .get(`${base(propertyA1)}/ota/accounts/${accountA1}/room-mappings/${rt.DLX}/rate-plan-mappings/${rp.BAR}`)
      .set(auth(tokenA))
      .expect(200);
    expect(ready.body.syncReadiness).toEqual({ ready: true, blockers: [] });
    const inactive = await api()
      .get(`${base(propertyA1)}/ota/accounts/${accountA1}/room-mappings/${rt.DLX}/rate-plan-mappings/${rp.NRF}`)
      .set(auth(tokenA))
      .expect(200);
    expect(inactive.body.syncReadiness).toEqual({ ready: false, blockers: ['MAPPING_INACTIVE'] });
  });

  describe('credential access boundary', () => {
    it('releases a redacting handle only for the exact tenant/property/account', async () => {
      const handle = await credentialAccess.openCredentials(scopeA1());
      expect(handle.getString('apiKey')).toBe(SECRET);
      expect(JSON.stringify({ handle })).not.toContain(SECRET);
      handle.dispose();

      await expect(credentialAccess.openCredentials({ ...scopeA1(), propertyId: propertyA2 })).rejects.toMatchObject({
        code: 'OTA_ACCOUNT_NOT_FOUND',
      });
      await expect(
        credentialAccess.openCredentials({ tenantId: tenantB, propertyId: propertyB, accountId: accountA1 }),
      ).rejects.toMatchObject({ code: 'OTA_ACCOUNT_NOT_FOUND' });
      await expect(credentialAccess.openCredentials({ ...scopeA1(), tenantId: tenantB })).rejects.toMatchObject({
        code: 'OTA_ACCOUNT_NOT_FOUND',
      });
    });

    it('refuses a disabled account, and recovers when re-enabled', async () => {
      await api().post(`${base(propertyA1)}/ota/accounts/${accountA1}/deactivate`).set(auth(tokenA)).expect(201);
      await expect(credentialAccess.openCredentials(scopeA1())).rejects.toMatchObject({ code: 'OTA_ACCOUNT_NOT_ENABLED' });
      await api().post(`${base(propertyA1)}/ota/accounts/${accountA1}/activate`).set(auth(tokenA)).expect(201);
      const handle = await credentialAccess.openCredentials(scopeA1());
      handle.dispose();
    });
  });

  describe('mapping resolver', () => {
    it('builds availability only for ACTIVE room mappings on active room types', async () => {
      const r = await resolver.buildAvailabilityUpdates(scopeA1(), range);
      expect(r.scope.externalPropertyId).toBe(`bcom-${suffix}`);
      expect(r.updates).toEqual(
        ['2027-03-01', '2027-03-02', '2027-03-03'].map((date) => ({
          externalRoomId: `EXT-DLX-${suffix}`,
          date,
          availableRooms: 4,
          stopSell: false,
          minStay: 2,
          maxStay: null,
        })),
      );
      expect(r.skippedRooms).toEqual(
        expect.arrayContaining([
          { roomTypeId: rt.STE, reason: 'ROOM_MAPPING_INACTIVE' },
          { roomTypeId: rt.OLD, reason: 'ROOM_TYPE_INACTIVE' },
        ]),
      );
    });

    it('builds rates for ready rate-plan mappings, skipping inactive days and mappings', async () => {
      const r = await resolver.buildRateUpdates(scopeA1(), range, { source: 'RATE_CALENDAR' });
      expect(r.updates).toEqual(
        ['2027-03-01', '2027-03-03'].map((date) => ({
          externalRoomId: `EXT-DLX-${suffix}`,
          externalRatePlanId: `EXT-BAR-${suffix}`,
          date,
          amount: '4500.00',
          currency: 'INR',
        })),
      );
      expect(r.skippedInactiveRateDays).toBe(1);
      expect(r.skippedRatePlans).toEqual([{ roomTypeId: rt.DLX, ratePlanId: rp.NRF, blockers: ['MAPPING_INACTIVE'] }]);
    });

    it('never prepares rates from an unapproved recommendation', async () => {
      await expect(
        resolver.buildRateUpdates(scopeA1(), range, {
          source: 'PRICING_RECOMMENDATION',
          recommendationId: 'rec-1',
          approvalStatus: 'PENDING',
        }),
      ).rejects.toMatchObject({ code: 'OTA_RATE_NOT_APPROVED' });
    });

    it('refuses cross-tenant and cross-property scopes', async () => {
      for (const scope of [
        { tenantId: tenantB, propertyId: propertyB, accountId: accountA1 },
        { ...scopeA1(), propertyId: propertyA2 },
        { tenantId: tenantA, propertyId: propertyA1, accountId: accountB },
      ]) {
        await expect(resolver.buildAvailabilityUpdates(scope, range)).rejects.toMatchObject({
          code: 'OTA_SCOPE_ACCOUNT_NOT_FOUND',
        });
      }
    });
  });

  describe('sync recorder with the simulated mock adapter', () => {
    const mockRegistry = () => {
      const mock = new MockOtaAdapter({ adapterId: 'mock.e2e' });
      return { mock, registry: new OtaAdapterRegistry([mock], { allowTestOnlyAdapters: true }) };
    };

    it('records an idempotent job, runs a simulated push and writes a redacted history row', async () => {
      const before = await accountHealth(accountA1);
      const availability = await resolver.buildAvailabilityUpdates(scopeA1(), range);
      const input = {
        ...scopeA1(),
        direction: 'OUTBOUND' as const,
        entityType: 'INVENTORY' as const,
        scopeKey: `${range.from}..${range.to}`,
        payload: availability.updates,
      };
      const first = await recorder.recordJob(input);
      const replay = await recorder.recordJob(input);
      expect(first.duplicate).toBe(false);
      expect(replay).toMatchObject({ duplicate: true, job: { id: first.job.id } });

      const running = await recorder.startAttempt(tenantA, first.job.id);
      expect(running).toMatchObject({ status: 'RUNNING', attemptCount: 1 });
      await expect(recorder.startAttempt(tenantA, first.job.id)).rejects.toMatchObject({
        code: 'OTA_SYNC_JOB_NOT_CLAIMABLE',
      });

      const { mock, registry: reg } = mockRegistry();
      const capability = reg.requireCapability(reg.get('mock.e2e'), 'availabilityPush');
      const credentials = await credentialAccess.openCredentials(scopeA1());
      const call = await runAdapterCall(() => capability.pushAvailability({ ...context(), credentials }, availability.updates));
      credentials.dispose();
      expect(call.ok).toBe(true);
      if (!call.ok) return;

      const done = await recorder.completeAttempt(
        tenantA,
        first.job.id,
        outcomeFromPushResult(call.value, summarizeAvailability(availability.updates, availability.skippedRooms.length)),
      );
      expect(done.status).toBe('SUCCEEDED');
      expect(mock.calls).toEqual([
        { capability: 'availabilityPush', tenantId: tenantA, propertyId: propertyA1, accountId: accountA1, itemCount: 3 },
      ]);

      const history = await prisma.otaSyncHistory.findMany({ where: { tenantId: tenantA, jobId: first.job.id } });
      expect(history).toHaveLength(1);
      expect(history[0]).toMatchObject({ status: 'SUCCEEDED', attemptCount: 1, errorCode: null });
      expect(history[0].payloadSummaryJson).toMatchObject({
        kind: 'AVAILABILITY',
        itemCount: 3,
        accepted: 3,
        rejected: 0,
        dateFrom: range.from,
        dateTo: range.to,
      });
      const stored = JSON.stringify(history[0]);
      expect(stored).not.toContain(SECRET);

      // A simulated success must never touch real account health.
      expect(await accountHealth(accountA1)).toEqual(before);
    });

    it('stores no rate amounts and retries, then fails permanently, per the policy', async () => {
      const rates = await resolver.buildRateUpdates(scopeA1(), range, { source: 'RATE_CALENDAR' });
      const { job } = await recorder.recordJob({
        ...scopeA1(),
        direction: 'OUTBOUND',
        entityType: 'RATE',
        scopeKey: `${range.from}..${range.to}`,
        payload: rates.updates,
      });
      const summary = summarizeRates(rates.updates);
      const { mock, registry: reg } = mockRegistry();
      mock.script('ratePush', { kind: 'FAIL', category: 'TRANSIENT' }, { kind: 'FAIL', category: 'AUTH' });
      const push = reg.requireCapability(reg.get('mock.e2e'), 'ratePush');

      const attempt = async () => {
        await recorder.startAttempt(tenantA, job.id);
        const credentials = await credentialAccess.openCredentials(scopeA1());
        const call = await runAdapterCall(() => push.pushRates({ ...context(), credentials }, rates.updates));
        credentials.dispose();
        if (call.ok) throw new Error('expected a simulated failure');
        return recorder.completeAttempt(tenantA, job.id, { kind: 'FAILED', error: call.error, summary });
      };

      const t0 = Date.now();
      const afterFirst = await attempt();
      expect(afterFirst).toMatchObject({ status: 'QUEUED', attemptCount: 1, lastErrorCode: 'MOCK_TRANSIENT' });
      expect(afterFirst.nextAttemptAt!.getTime()).toBeGreaterThanOrEqual(t0 + 5_000 - 1_000);

      const afterSecond = await attempt();
      expect(afterSecond).toMatchObject({ status: 'FAILED', attemptCount: 2, lastErrorCode: 'MOCK_AUTH' });
      await expect(recorder.startAttempt(tenantA, job.id)).rejects.toMatchObject({ code: 'OTA_SYNC_JOB_NOT_CLAIMABLE' });

      const history = await prisma.otaSyncHistory.findMany({
        where: { tenantId: tenantA, jobId: job.id },
        orderBy: { attemptCount: 'asc' },
      });
      expect(history.map((h) => [h.attemptCount, h.status, h.errorCode])).toEqual([
        [1, 'FAILED', 'MOCK_TRANSIENT'],
        [2, 'FAILED', 'MOCK_AUTH'],
      ]);
      const stored = JSON.stringify(history);
      expect(stored).not.toContain('4500');
      expect(stored).not.toContain(SECRET);
    });

    it('dead-letters a retryable failure once attempts are exhausted', async () => {
      const { job } = await recorder.recordJob({
        ...scopeA1(),
        direction: 'OUTBOUND',
        entityType: 'CONNECTION',
        scopeKey: 'connection-test',
        payload: { check: suffix },
        maxAttempts: 1,
      });
      await recorder.startAttempt(tenantA, job.id);
      const { registry: reg, mock } = mockRegistry();
      mock.script('connectionTest', { kind: 'FAIL', category: 'TIMEOUT' });
      const cap = reg.requireCapability(reg.get('mock.e2e'), 'connectionTest');
      const credentials = await credentialAccess.openCredentials(scopeA1());
      const call = await runAdapterCall(() => cap.testConnection({ ...context(), credentials }));
      credentials.dispose();
      expect(call.ok).toBe(false);
      if (call.ok) return;
      const done = await recorder.completeAttempt(tenantA, job.id, { kind: 'FAILED', error: call.error });
      expect(done.status).toBe('DEAD_LETTERED');
      expect(await accountHealth(accountA1)).toMatchObject({ lastHealthCheckAt: null, lastErrorCode: null });
    });

    it('admits only one of two concurrent claims', async () => {
      const { job } = await recorder.recordJob({
        ...scopeA1(),
        direction: 'OUTBOUND',
        entityType: 'INVENTORY',
        scopeKey: 'race',
        payload: { race: suffix },
      });
      const results = await Promise.allSettled([recorder.startAttempt(tenantA, job.id), recorder.startAttempt(tenantA, job.id)]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    });

    it('refuses jobs and claims outside the tenant/property scope', async () => {
      await expect(
        recorder.recordJob({
          ...scopeA1(),
          propertyId: propertyA2,
          direction: 'OUTBOUND',
          entityType: 'INVENTORY',
          scopeKey: 'x',
          payload: {},
        }),
      ).rejects.toMatchObject({ code: 'OTA_SYNC_ACCOUNT_SCOPE' });
      await expect(
        recorder.recordJob({
          tenantId: tenantB,
          propertyId: propertyB,
          accountId: accountA1,
          direction: 'OUTBOUND',
          entityType: 'INVENTORY',
          scopeKey: 'x',
          payload: {},
        }),
      ).rejects.toMatchObject({ code: 'OTA_SYNC_ACCOUNT_SCOPE' });

      const { job } = await recorder.recordJob({
        ...scopeA1(),
        direction: 'OUTBOUND',
        entityType: 'INVENTORY',
        scopeKey: 'scope-check',
        payload: { s: suffix },
      });
      await expect(recorder.startAttempt(tenantB, job.id)).rejects.toMatchObject({ code: 'OTA_SYNC_JOB_NOT_CLAIMABLE' });
    });
  });

  describe('sync recorder idempotency (no queue; recorder calls only)', () => {
    const input = (scopeKey: string, payload: unknown) => ({
      ...scopeA1(),
      direction: 'OUTBOUND' as const,
      entityType: 'RATE' as const,
      scopeKey: `${scopeKey}-${suffix}`,
      payload,
    });
    const finish = async (jobId: string, outcome: Parameters<OtaSyncRecorderService['completeAttempt']>[2]) => {
      await recorder.startAttempt(tenantA, jobId);
      return recorder.completeAttempt(tenantA, jobId, outcome);
    };
    const succeeded = { kind: 'SUCCEEDED' as const };

    it('treats identical content as a duplicate only while its job is QUEUED or RUNNING', async () => {
      const payload = [{ date: '2027-03-01', amount: '4500.00' }];
      const first = await recorder.recordJob(input('active', payload));
      expect(first.duplicate).toBe(false);
      expect(first.job.idempotencyKey).toMatch(/^ota:v2:[0-9a-f]{64}:g0$/);
      expect(await recorder.recordJob(input('active', payload))).toMatchObject({ duplicate: true, job: { id: first.job.id } });

      await recorder.startAttempt(tenantA, first.job.id);
      expect(await recorder.recordJob(input('active', payload))).toMatchObject({ duplicate: true, job: { id: first.job.id } });

      await recorder.completeAttempt(tenantA, first.job.id, succeeded);
      const next = await recorder.recordJob(input('active', payload));
      expect(next.duplicate).toBe(false);
      expect(next.job.id).not.toBe(first.job.id);
      expect(next.job.idempotencyKey).toBe(first.job.idempotencyKey.replace(/:g0$/, ':g1'));
      expect(next.job.status).toBe('QUEUED');
    });

    it('records a successful payload again after an intervening different payload (4500 → 5000 → 4500)', async () => {
      const p4500 = [{ date: '2027-03-01', amount: '4500.00' }];
      const p5000 = [{ date: '2027-03-01', amount: '5000.00' }];
      const a = await recorder.recordJob(input('flip', p4500));
      await finish(a.job.id, succeeded);
      const b = await recorder.recordJob(input('flip', p5000));
      expect(b.duplicate).toBe(false);
      await finish(b.job.id, succeeded);
      const c = await recorder.recordJob(input('flip', p4500));
      expect(c.duplicate).toBe(false);
      expect(c.job.id).not.toBe(a.job.id);
      expect(c.job).toMatchObject({ status: 'QUEUED', attemptCount: 0, payloadHash: a.job.payloadHash });
    });

    it('records the same payload again after a permanent failure or dead-lettering', async () => {
      const payload = [{ date: '2027-03-02', amount: '4700.00' }];
      const failed = await recorder.recordJob(input('terminal', payload));
      const done = await finish(failed.job.id, { kind: 'FAILED', error: new OtaAdapterError('AUTH', 'simulated') });
      expect(done.status).toBe('FAILED');
      const retry = await recorder.recordJob(input('terminal', payload));
      expect(retry).toMatchObject({ duplicate: false, job: { status: 'QUEUED' } });
      expect(retry.job.id).not.toBe(failed.job.id);

      const dead = await recorder.recordJob({ ...input('dead', payload), maxAttempts: 1 });
      await recorder.startAttempt(tenantA, dead.job.id);
      const deadDone = await recorder.completeAttempt(tenantA, dead.job.id, {
        kind: 'FAILED',
        error: new OtaAdapterError('TIMEOUT', 'simulated'),
      });
      expect(deadDone.status).toBe('DEAD_LETTERED');
      expect((await recorder.recordJob(input('dead', payload))).duplicate).toBe(false);
    });

    it('creates exactly one job for concurrent identical requests', async () => {
      const payload = [{ date: '2027-03-03', amount: '4800.00' }];
      const results = await Promise.all(Array.from({ length: 6 }, () => recorder.recordJob(input('race', payload))));
      expect(new Set(results.map((r) => r.job.id)).size).toBe(1);
      expect(results.filter((r) => !r.duplicate)).toHaveLength(1);
      const stored = await prisma.otaSyncJob.count({
        where: { tenantId: tenantA, payloadHash: results[0].job.payloadHash, idempotencyKey: results[0].job.idempotencyKey },
      });
      expect(stored).toBe(1);

      // Once that job is terminal, a concurrent burst again yields exactly one new job.
      await finish(results[0].job.id, succeeded);
      const again = await Promise.all(Array.from({ length: 6 }, () => recorder.recordJob(input('race', payload))));
      expect(new Set(again.map((r) => r.job.id)).size).toBe(1);
      expect(again[0].job.id).not.toBe(results[0].job.id);
      expect(again.filter((r) => !r.duplicate)).toHaveLength(1);
    });

    it('keeps identical content of different tenants and accounts apart', async () => {
      const payload = [{ date: '2027-03-01', amount: '4500.00' }];
      const a = await recorder.recordJob(input('isolation', payload));
      const b = await recorder.recordJob({ ...input('isolation', payload), tenantId: tenantB, propertyId: propertyB, accountId: accountB });
      expect(a.duplicate).toBe(false);
      expect(b.duplicate).toBe(false);
      expect(b.job.tenantId).toBe(tenantB);
      expect(b.job.idempotencyKey).not.toBe(a.job.idempotencyKey);
    });

    it('rejects invalid attempt limits', async () => {
      for (const maxAttempts of [0, -1, 1.5, 11]) {
        await expect(recorder.recordJob({ ...input('limits', [maxAttempts]), maxAttempts })).rejects.toMatchObject({
          code: 'OTA_SYNC_INVALID_MAX_ATTEMPTS',
        });
      }
    });
  });

  describe('tenant suspension and inactive properties', () => {
    const recordInput = () => ({
      ...scopeA1(),
      direction: 'OUTBOUND' as const,
      entityType: 'INVENTORY' as const,
      scopeKey: `status-${suffix}`,
      payload: { status: suffix },
    });

    it('refuses credentials, resolution and job recording for a suspended tenant', async () => {
      const { status } = await prisma.tenant.findUniqueOrThrow({ where: { id: tenantA }, select: { status: true } });
      await prisma.tenant.update({ where: { id: tenantA }, data: { status: 'SUSPENDED' } });
      try {
        await expect(credentialAccess.openCredentials(scopeA1())).rejects.toMatchObject({ code: 'OTA_TENANT_SUSPENDED' });
        await expect(resolver.buildAvailabilityUpdates(scopeA1(), range)).rejects.toMatchObject({
          code: 'OTA_SCOPE_TENANT_SUSPENDED',
        });
        await expect(resolver.buildRateUpdates(scopeA1(), range, { source: 'RATE_CALENDAR' })).rejects.toMatchObject({
          code: 'OTA_SCOPE_TENANT_SUSPENDED',
        });
        await expect(recorder.recordJob(recordInput())).rejects.toMatchObject({ code: 'OTA_SYNC_TENANT_SUSPENDED' });
      } finally {
        await prisma.tenant.update({ where: { id: tenantA }, data: { status } });
      }
      (await credentialAccess.openCredentials(scopeA1())).dispose();
    });

    it('refuses credentials, resolution and job recording for an inactive property', async () => {
      await prisma.property.update({ where: { id: propertyA1 }, data: { isActive: false } });
      try {
        await expect(credentialAccess.openCredentials(scopeA1())).rejects.toMatchObject({ code: 'OTA_PROPERTY_INACTIVE' });
        expect(await resolver.resolveScope(scopeA1())).toEqual({ ok: false, blockers: ['PROPERTY_INACTIVE'] });
        await expect(recorder.recordJob(recordInput())).rejects.toMatchObject({ code: 'OTA_SYNC_PROPERTY_INACTIVE' });
      } finally {
        await prisma.property.update({ where: { id: propertyA1 }, data: { isActive: true } });
      }
      expect((await resolver.resolveScope(scopeA1())).ok).toBe(true);
    });
  });

  it('made no outbound network request and left account health untouched', async () => {
    const [fetchSpy, ...nodeSpies] = networkSpies;
    expect(fetchSpy).not.toHaveBeenCalled();
    // supertest talks to the in-process app over loopback; anything else is outbound.
    const loopback = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
    const outbound = nodeSpies
      .flatMap((spy) => spy.mock.calls)
      .map(([target]) => {
        if (typeof target === 'string' || target instanceof URL) return new URL(String(target)).hostname;
        const opts = target as { hostname?: string; host?: string };
        return opts.hostname ?? opts.host ?? 'localhost';
      })
      .filter((host) => !loopback.has(host));
    expect(outbound).toEqual([]);
    const health = await accountHealth(accountA1);
    expect(health).toMatchObject({ status: 'CONNECTED', lastHealthCheckAt: null, lastSuccessfulSyncAt: null, lastErrorCode: null });
  });
});
