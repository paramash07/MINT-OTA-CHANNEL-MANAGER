import { Inject, Injectable, Module, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Queue } from 'bullmq';
import type { RedisOptions } from 'ioredis';
import {
  DEFAULT_QUEUE_PREFIX,
  OTA_SYNC_QUEUE,
  OtaSyncQueueJobData,
  QUEUE_CONNECTION_OPTIONS,
  QUEUE_PREFIX,
} from './queue.constants';
import { buildQueueConnectionOptions } from './redis-connection';

/**
 * Delivery options: BullMQ never retries (`attempts: 1`) — retry timing lives in
 * PostgreSQL `nextAttemptAt` — and finished deliveries are removed so Redis holds
 * nothing but in-flight `{ syncJobId }` messages.
 */
export const OTA_SYNC_DELIVERY_OPTIONS = Object.freeze({
  attempts: 1,
  removeOnComplete: true,
  removeOnFail: true,
});

/** Producer side of the OTA sync queue (used by the relay in the worker process). */
@Injectable()
export class OtaSyncQueue implements OnModuleDestroy {
  readonly queue: Queue<OtaSyncQueueJobData>;

  constructor(
    @Inject(QUEUE_CONNECTION_OPTIONS) connection: RedisOptions,
    @Inject(QUEUE_PREFIX) prefix: string,
  ) {
    this.queue = new Queue<OtaSyncQueueJobData>(OTA_SYNC_QUEUE, {
      connection,
      prefix,
      defaultJobOptions: { ...OTA_SYNC_DELIVERY_OPTIONS },
    });
    // Connection errors surface on the failing call; the relay treats them as
    // "Redis unavailable" and leaves the work QUEUED in PostgreSQL.
    this.queue.on('error', () => undefined);
  }

  async onModuleDestroy(): Promise<void> {
    await this.queue.close();
  }
}

/**
 * Queue infrastructure for the OTA worker process only. The API process does not
 * import this module: sync requests are written to PostgreSQL and never wait on Redis.
 */
@Module({
  providers: [
    { provide: QUEUE_PREFIX, useValue: DEFAULT_QUEUE_PREFIX },
    {
      provide: QUEUE_CONNECTION_OPTIONS,
      inject: [ConfigService],
      useFactory: (config: ConfigService) => buildQueueConnectionOptions(config, 'producer'),
    },
    OtaSyncQueue,
  ],
  exports: [QUEUE_PREFIX, QUEUE_CONNECTION_OPTIONS, OtaSyncQueue],
})
export class QueueModule {}
