import { ConfigService } from '@nestjs/config';
import { Job } from 'bullmq';
import {
  buildOtaSyncJobData,
  otaSyncDeliveryJobId,
  parseOtaSyncJobData,
} from './queue.constants';
import { OTA_SYNC_DELIVERY_OPTIONS } from './queue.module';
import { buildQueueConnectionOptions } from './redis-connection';

const ID = '0b5e8f3a-1c2d-4e5f-8a9b-0c1d2e3f4a5b';

/** Runs the installed BullMQ's own job-option validation (no Redis needed). */
function bullmqAcceptsJobId(jobId: string): boolean {
  const job = Object.create(Job.prototype) as { name: string; opts: Record<string, unknown> };
  job.name = 'deliver';
  job.opts = { jobId };
  try {
    (job as unknown as { validateOptions(jobData: { data: string }): void }).validateOptions({ data: '{}' });
    return true;
  } catch {
    return false;
  }
}

describe('OTA sync delivery job ids', () => {
  it('uses sync-<uuid>-a<attempt>', () => {
    expect(otaSyncDeliveryJobId(ID, 1)).toBe(`sync-${ID}-a1`);
    expect(otaSyncDeliveryJobId(ID.toUpperCase(), 10)).toBe(`sync-${ID}-a10`);
  });

  it('is accepted by the installed BullMQ, which rejects ":" and integer ids', () => {
    expect(bullmqAcceptsJobId(otaSyncDeliveryJobId(ID, 3))).toBe(true);
    // The format first considered; BullMQ 5.81.6 refuses it.
    expect(bullmqAcceptsJobId(`${ID}:3`)).toBe(false);
    expect(bullmqAcceptsJobId('12345')).toBe(false);
  });

  it('rejects invalid sync job ids and attempt numbers', () => {
    for (const bad of ['', 'not-a-uuid', `${ID}x`, '1']) {
      expect(() => otaSyncDeliveryJobId(bad, 1)).toThrow(/UUID/);
    }
    for (const attempt of [0, -1, 1.5, 11, NaN]) {
      expect(() => otaSyncDeliveryJobId(ID, attempt)).toThrow(/attempt/);
    }
  });
});

describe('OTA sync queue job data', () => {
  it('carries only the sync job id', () => {
    expect(buildOtaSyncJobData(ID.toUpperCase())).toEqual({ syncJobId: ID });
    expect(() => buildOtaSyncJobData('x')).toThrow();
  });

  it('ignores every other field of delivered data and rejects malformed data', () => {
    expect(parseOtaSyncJobData({ syncJobId: ID, tenantId: 'attacker', payload: [{ amount: '1' }] })).toEqual({
      syncJobId: ID,
    });
    for (const bad of [null, undefined, 'x', [ID], {}, { syncJobId: 'x' }, { syncJobId: 42 }]) {
      expect(parseOtaSyncJobData(bad)).toBeNull();
    }
  });

  it('delivers once and keeps retries in PostgreSQL', () => {
    expect(OTA_SYNC_DELIVERY_OPTIONS).toEqual({ attempts: 1, removeOnComplete: true, removeOnFail: true });
  });
});

describe('buildQueueConnectionOptions', () => {
  const config = new ConfigService({ REDIS_HOST: 'redis.internal', REDIS_PORT: 6380, REDIS_PASSWORD: 'pw' });

  it('uses the existing REDIS_* settings with BullMQ-compatible options', () => {
    const producer = buildQueueConnectionOptions(config, 'producer');
    expect(producer).toMatchObject({ host: 'redis.internal', port: 6380, password: 'pw', maxRetriesPerRequest: null });
    // Producers fail fast while Redis is down; the job stays QUEUED in PostgreSQL.
    expect(producer.enableOfflineQueue).toBe(false);
    expect(buildQueueConnectionOptions(config, 'worker').enableOfflineQueue).toBe(true);
  });

  it('omits an empty password and bounds reconnect delays', () => {
    const options = buildQueueConnectionOptions(new ConfigService({ REDIS_PASSWORD: '' }), 'worker');
    expect(options.password).toBeUndefined();
    expect(options.host).toBe('localhost');
    expect(options.port).toBe(6379);
    const retry = options.retryStrategy as (times: number) => number;
    expect(retry(1)).toBe(500);
    expect(retry(1_000)).toBe(10_000);
  });
});
