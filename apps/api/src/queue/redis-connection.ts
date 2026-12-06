import { ConfigService } from '@nestjs/config';
import type { RedisOptions } from 'ioredis';

export type QueueConnectionRole = 'producer' | 'worker';

/**
 * ioredis options for BullMQ, built from the existing REDIS_HOST / REDIS_PORT /
 * REDIS_PASSWORD settings (validated in env.validation.ts). No new variables.
 *
 * - `maxRetriesPerRequest: null` is required by BullMQ workers and blocking commands.
 * - Producers (the relay) disable the offline queue so `add` fails fast while Redis is
 *   down. Nothing is lost: the job stays QUEUED in PostgreSQL and the next relay tick
 *   delivers it once Redis is back.
 * - Workers keep the offline queue and reconnect with a bounded backoff.
 */
export function buildQueueConnectionOptions(config: ConfigService, role: QueueConnectionRole): RedisOptions {
  const password = config.get<string>('REDIS_PASSWORD') || undefined;
  return {
    host: config.get<string>('REDIS_HOST', 'localhost'),
    port: Number(config.get<number>('REDIS_PORT', 6379)),
    password,
    maxRetriesPerRequest: null,
    enableOfflineQueue: role === 'worker',
    connectTimeout: 10_000,
    retryStrategy: (times: number) => Math.min(times * 500, 10_000),
  };
}
