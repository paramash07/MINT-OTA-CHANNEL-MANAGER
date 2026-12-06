import { OtaProviderCode, OtaSyncJob } from '@prisma/client';
import { CredentialHandle } from '../adapters/core/credential-handle';
import { OtaAdapterError } from '../adapters/core/ota-adapter-error';
import { OtaAdapterRegistry } from '../adapters/ota-adapter-registry';
import { createProductionAdapters } from '../adapters/providers';
import { MockOtaAdapter } from '../adapters/testing/mock-ota.adapter';
import { OtaCredentialAccessService } from '../ota-credential-access.service';
import { OtaMappingResolverService } from '../ota-mapping-resolver.service';
import { OtaSyncRecorderError, OtaSyncRecorderService } from '../ota-sync-recorder.service';
import { OtaSyncProcessorService } from './ota-sync-processor.service';
import { OtaSyncReaperService } from './ota-sync-reaper.service';
import { OtaSyncRelayService } from './ota-sync-relay.service';
import { OtaSyncWorkerService } from './ota-sync-worker.service';

const JOB_ID = '11111111-1111-4111-8111-111111111111';
const TENANT_ID = '22222222-2222-4222-8222-222222222222';
const PROPERTY_ID = '33333333-3333-4333-8333-333333333333';
const ACCOUNT_ID = '44444444-4444-4444-8444-444444444444';

function makeJob(overrides: Partial<OtaSyncJob> = {}): OtaSyncJob {
  const now = new Date('2026-12-06T12:00:00.000Z');
  return {
    id: JOB_ID,
    tenantId: TENANT_ID,
    accountId: ACCOUNT_ID,
    propertyId: PROPERTY_ID,
    direction: 'OUTBOUND',
    entityType: 'INVENTORY',
    entityId: null,
    idempotencyKey: 'ota:v2:test:g0',
    payloadHash: '0'.repeat(64),
    status: 'RUNNING',
    attemptCount: 1,
    maxAttempts: 5,
    nextAttemptAt: now,
    lastAttemptAt: now,
    lastErrorCode: null,
    rangeStart: new Date('2026-12-10T00:00:00.000Z'),
    rangeEnd: new Date('2026-12-12T00:00:00.000Z'),
    leaseExpiresAt: new Date('2026-12-06T12:05:00.000Z'),
    leaseOwner: 'worker-1',
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe('OtaSyncProcessorService', () => {
  let recorder: jest.Mocked<
    Pick<OtaSyncRecorderService, 'claimJob' | 'cancelAttempt' | 'completeAttempt' | 'listDueJobs' | 'listExpiredLeases' | 'recoverExpiredLease'>
  >;
  let mappingResolver: jest.Mocked<Pick<OtaMappingResolverService, 'resolveScope' | 'buildAvailabilityUpdates'>>;
  let credentialAccess: jest.Mocked<Pick<OtaCredentialAccessService, 'openCredentials'>>;

  beforeEach(() => {
    recorder = {
      claimJob: jest.fn(),
      cancelAttempt: jest.fn(),
      completeAttempt: jest.fn(),
      listDueJobs: jest.fn(),
      listExpiredLeases: jest.fn(),
      recoverExpiredLease: jest.fn(),
    };
    mappingResolver = {
      resolveScope: jest.fn(),
      buildAvailabilityUpdates: jest.fn(),
    };
    credentialAccess = {
      openCredentials: jest.fn(),
    };
  });

  function buildProcessor(registry: OtaAdapterRegistry): OtaSyncProcessorService {
    return new OtaSyncProcessorService(
      recorder as unknown as OtaSyncRecorderService,
      mappingResolver as unknown as OtaMappingResolverService,
      credentialAccess as unknown as OtaCredentialAccessService,
      registry,
    );
  }

  it('ignores invalid job ids without touching the database', async () => {
    const processor = buildProcessor(new OtaAdapterRegistry(createProductionAdapters()));
    const result = await processor.processSyncJob('not-a-uuid', 'worker-1');
    expect(result).toEqual({ status: 'SKIPPED', reason: 'INVALID_JOB_ID' });
    expect(recorder.claimJob).not.toHaveBeenCalled();
  });

  it('skips when claimJob refuses due to ACCOUNT_BUSY or NOT_DUE', async () => {
    const processor = buildProcessor(new OtaAdapterRegistry(createProductionAdapters()));
    recorder.claimJob.mockResolvedValue({ claimed: false, reason: 'ACCOUNT_BUSY' });

    const result = await processor.processSyncJob(JOB_ID, 'worker-1');
    expect(result).toEqual({ status: 'SKIPPED', reason: 'ACCOUNT_BUSY' });
    expect(mappingResolver.resolveScope).not.toHaveBeenCalled();
    expect(credentialAccess.openCredentials).not.toHaveBeenCalled();
  });

  it('blocks RATE jobs immediately and never opens credentials or calls an adapter', async () => {
    const mockAdapter = new MockOtaAdapter();
    const processor = buildProcessor(new OtaAdapterRegistry([mockAdapter], { allowTestOnlyAdapters: true }));
    const job = makeJob({ entityType: 'RATE' });
    recorder.claimJob.mockResolvedValue({ claimed: true, job });
    recorder.cancelAttempt.mockResolvedValue({ ...job, status: 'CANCELLED', lastErrorCode: 'OTA_RATE_PUSH_BLOCKED' });

    const result = await processor.processSyncJob(JOB_ID, 'worker-1');
    expect(result.status).toBe('CANCELLED');
    expect(recorder.cancelAttempt).toHaveBeenCalledWith(
      TENANT_ID,
      JOB_ID,
      { attemptCount: 1, leaseOwner: 'worker-1' },
      expect.objectContaining({ code: 'OTA_RATE_PUSH_BLOCKED' }),
    );
    expect(credentialAccess.openCredentials).not.toHaveBeenCalled();
    expect(mockAdapter.calls).toHaveLength(0);
  });

  it('cancels the attempt when scope revalidation fails', async () => {
    const processor = buildProcessor(new OtaAdapterRegistry(createProductionAdapters()));
    const job = makeJob();
    recorder.claimJob.mockResolvedValue({ claimed: true, job });
    mappingResolver.resolveScope.mockResolvedValue({ ok: false, blockers: ['TENANT_SUSPENDED'] });
    recorder.cancelAttempt.mockResolvedValue({ ...job, status: 'CANCELLED', lastErrorCode: 'OTA_TENANT_SUSPENDED' });

    const result = await processor.processSyncJob(JOB_ID, 'worker-1');
    expect(result.status).toBe('CANCELLED');
    expect(credentialAccess.openCredentials).not.toHaveBeenCalled();
  });

  it('fails with OTA_CAPABILITY_NOT_SUPPORTED for production NOT_IMPLEMENTED adapters and disposes credentials', async () => {
    const processor = buildProcessor(new OtaAdapterRegistry(createProductionAdapters()));
    const job = makeJob();
    const handle = new CredentialHandle({ apiKey: 'secret-key' });
    const disposeSpy = jest.spyOn(handle, 'dispose');

    recorder.claimJob.mockResolvedValue({ claimed: true, job });
    mappingResolver.resolveScope.mockResolvedValue({
      ok: true,
      scope: {
        tenantId: TENANT_ID,
        propertyId: PROPERTY_ID,
        accountId: ACCOUNT_ID,
        providerCode: OtaProviderCode.BOOKING_COM,
        externalPropertyId: 'ext-prop-1',
      },
    });
    mappingResolver.buildAvailabilityUpdates.mockResolvedValue({
      scope: {
        tenantId: TENANT_ID,
        propertyId: PROPERTY_ID,
        accountId: ACCOUNT_ID,
        providerCode: OtaProviderCode.BOOKING_COM,
        externalPropertyId: 'ext-prop-1',
      },
      updates: [{ externalRoomId: 'ext-room-1', date: '2026-12-10', availableRooms: 3, stopSell: false, minStay: 1, maxStay: null }],
      skippedRooms: [],
    });
    credentialAccess.openCredentials.mockResolvedValue(handle);
    recorder.completeAttempt.mockResolvedValue({ ...job, status: 'FAILED', lastErrorCode: 'OTA_CAPABILITY_NOT_SUPPORTED' });

    const result = await processor.processSyncJob(JOB_ID, 'worker-1');
    expect(result.status).toBe('FAILED');
    if (result.status === 'FAILED') {
      expect(result.code).toBe('OTA_CAPABILITY_NOT_SUPPORTED');
    }
    expect(disposeSpy).toHaveBeenCalledTimes(1);
    expect(recorder.completeAttempt).toHaveBeenCalledWith(
      TENANT_ID,
      JOB_ID,
      expect.objectContaining({
        kind: 'FAILED',
        error: expect.objectContaining({ category: 'UNSUPPORTED', code: 'OTA_CAPABILITY_NOT_SUPPORTED' }),
      }),
      {},
      { attemptCount: 1, leaseOwner: 'worker-1' },
    );
  });

  it('succeeds with MockOtaAdapter, disposes credentials in finally, and records summary', async () => {
    const mockAdapter = new MockOtaAdapter({ providers: [OtaProviderCode.BOOKING_COM] });
    mockAdapter.script('availabilityPush', { kind: 'SUCCESS' });
    const processor = buildProcessor(new OtaAdapterRegistry([mockAdapter], { allowTestOnlyAdapters: true }));
    const job = makeJob();
    const handle = new CredentialHandle({ apiKey: 'secret-key' });
    const disposeSpy = jest.spyOn(handle, 'dispose');

    recorder.claimJob.mockResolvedValue({ claimed: true, job });
    mappingResolver.resolveScope.mockResolvedValue({
      ok: true,
      scope: {
        tenantId: TENANT_ID,
        propertyId: PROPERTY_ID,
        accountId: ACCOUNT_ID,
        providerCode: OtaProviderCode.BOOKING_COM,
        externalPropertyId: 'ext-prop-1',
      },
    });
    mappingResolver.buildAvailabilityUpdates.mockResolvedValue({
      scope: {
        tenantId: TENANT_ID,
        propertyId: PROPERTY_ID,
        accountId: ACCOUNT_ID,
        providerCode: OtaProviderCode.BOOKING_COM,
        externalPropertyId: 'ext-prop-1',
      },
      updates: [{ externalRoomId: 'ext-room-1', date: '2026-12-10', availableRooms: 4, stopSell: false, minStay: 1, maxStay: null }],
      skippedRooms: [],
    });
    credentialAccess.openCredentials.mockResolvedValue(handle);
    recorder.completeAttempt.mockResolvedValue({ ...job, status: 'SUCCEEDED' });

    const result = await processor.processSyncJob(JOB_ID, 'worker-1');
    expect(result.status).toBe('SUCCEEDED');
    expect(disposeSpy).toHaveBeenCalledTimes(1);
    expect(mockAdapter.calls).toHaveLength(1);
    expect(recorder.completeAttempt).toHaveBeenCalledWith(
      TENANT_ID,
      JOB_ID,
      expect.objectContaining({ kind: 'SUCCEEDED' }),
      {},
      { attemptCount: 1, leaseOwner: 'worker-1' },
    );
  });

  it('handles LOST_LEASE gracefully when completeAttempt throws OTA_SYNC_JOB_NOT_RUNNING', async () => {
    const processor = buildProcessor(new OtaAdapterRegistry(createProductionAdapters()));
    const job = makeJob();
    recorder.claimJob.mockResolvedValue({ claimed: true, job });
    mappingResolver.resolveScope.mockResolvedValue({
      ok: true,
      scope: {
        tenantId: TENANT_ID,
        propertyId: PROPERTY_ID,
        accountId: ACCOUNT_ID,
        providerCode: OtaProviderCode.BOOKING_COM,
        externalPropertyId: 'ext-prop-1',
      },
    });
    mappingResolver.buildAvailabilityUpdates.mockRejectedValue(new OtaAdapterError('TRANSIENT', 'db glitch'));
    recorder.completeAttempt.mockRejectedValue(new OtaSyncRecorderError('OTA_SYNC_JOB_NOT_RUNNING'));

    const result = await processor.processSyncJob(JOB_ID, 'worker-1');
    expect(result).toEqual({ status: 'LOST_LEASE', jobId: JOB_ID });
  });
});

describe('OtaSyncRelayService & OtaSyncReaperService', () => {
  it('relay enqueues only syncJobId with deterministic delivery jobId and survives Redis errors', async () => {
    const add = jest.fn().mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('ECONNREFUSED'));
    const recorder = {
      listFairDueJobs: jest.fn().mockResolvedValue([
        { id: JOB_ID, attemptCount: 0 },
        { id: '55555555-5555-4555-8555-555555555555', attemptCount: 2 },
      ]),
    };
    const relay = new OtaSyncRelayService(
      recorder as unknown as OtaSyncRecorderService,
      { queue: { add } } as never,
    );

    const res = await relay.runRelayTick(new Date('2026-12-06T12:00:00.000Z'));
    expect(res).toEqual({ dueCount: 2, enqueuedCount: 1 });
    expect(add).toHaveBeenNthCalledWith(
      1,
      'sync',
      { syncJobId: JOB_ID },
      expect.objectContaining({ attempts: 1, removeOnComplete: true, removeOnFail: true, jobId: `sync-${JOB_ID}-a1` }),
    );
  });

  it('reaper recovers expired leases via recoverExpiredLease', async () => {
    const recorder = {
      listExpiredLeases: jest.fn().mockResolvedValue([JOB_ID]),
      recoverExpiredLease: jest.fn().mockResolvedValue(makeJob({ status: 'QUEUED' })),
    };
    const reaper = new OtaSyncReaperService(recorder as unknown as OtaSyncRecorderService);

    const res = await reaper.runReaperTick(new Date('2026-12-06T12:00:00.000Z'));
    expect(res).toEqual({ expiredCount: 1, recoveredCount: 1 });
    expect(recorder.recoverExpiredLease).toHaveBeenCalledWith(JOB_ID, { now: new Date('2026-12-06T12:00:00.000Z') });
  });
});

describe('OtaSyncWorkerService scheduler recovery (M1)', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('retries scheduler registration when Redis fails on startup and stops on destroy', async () => {
    jest.useFakeTimers();
    const upsertJobScheduler = jest
      .fn()
      .mockRejectedValueOnce(new Error('ECONNREFUSED'))
      .mockResolvedValue({});

    const worker = new OtaSyncWorkerService(
      { get: jest.fn((_k: string, d?: unknown) => d) } as never,
      'mint-test',
      {} as never,
      {} as never,
      {} as never,
    );

    // Inject mock BullMQ handles without opening real Redis sockets.
    (worker as unknown as { maintenanceQueue: { upsertJobScheduler: jest.Mock; close: jest.Mock } }).maintenanceQueue = {
      upsertJobScheduler,
      close: jest.fn().mockResolvedValue(undefined),
    };

    const first = await worker.registerMaintenanceSchedulers();
    expect(first).toBe(false);
    (worker as unknown as { scheduleMaintenanceRegistrationRetry: () => void }).scheduleMaintenanceRegistrationRetry();

    await jest.advanceTimersByTimeAsync(5_000);
    // Second call succeeds and registers both relay and reaper schedulers idempotently.
    expect(upsertJobScheduler).toHaveBeenCalledTimes(3);

    await worker.onModuleDestroy();
  });
});
