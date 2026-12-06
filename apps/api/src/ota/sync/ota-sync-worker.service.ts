import { randomUUID } from 'crypto';
import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Job, Queue, Worker } from 'bullmq';
import {
  OTA_SYNC_MAINTENANCE_QUEUE,
  OTA_SYNC_QUEUE,
  OtaSyncQueueJobData,
  parseOtaSyncJobData,
  QUEUE_PREFIX,
} from '../../queue/queue.constants';
import { buildQueueConnectionOptions } from '../../queue/redis-connection';
import { OtaSyncProcessorService } from './ota-sync-processor.service';
import { OtaSyncReaperService } from './ota-sync-reaper.service';
import { OtaSyncRelayService } from './ota-sync-relay.service';
import { REAPER_INTERVAL_MS, RELAY_INTERVAL_MS } from './sync-timing';

const WORKER_CONCURRENCY = 5;
const RELAY_SCHEDULER_ID = 'ota-sync-relay';
const REAPER_SCHEDULER_ID = 'ota-sync-reaper';
const SCHEDULER_RETRY_MS = 5_000;

@Injectable()
export class OtaSyncWorkerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OtaSyncWorkerService.name);
  readonly workerId = `ota-worker-${process.pid}-${randomUUID().slice(0, 8)}`;

  private syncWorker?: Worker<OtaSyncQueueJobData>;
  private maintenanceQueue?: Queue;
  private maintenanceWorker?: Worker;
  private schedulerRetryTimer?: NodeJS.Timeout;
  private destroyed = false;

  constructor(
    private readonly config: ConfigService,
    @Inject(QUEUE_PREFIX) private readonly prefix: string,
    private readonly processor: OtaSyncProcessorService,
    private readonly relay: OtaSyncRelayService,
    private readonly reaper: OtaSyncReaperService,
  ) {}

  async onModuleInit(): Promise<void> {
    const workerConnection = buildQueueConnectionOptions(this.config, 'worker');
    const producerConnection = buildQueueConnectionOptions(this.config, 'producer');

    this.syncWorker = new Worker<OtaSyncQueueJobData>(
      OTA_SYNC_QUEUE,
      async (job: Job<OtaSyncQueueJobData>) => {
        const parsed = parseOtaSyncJobData(job.data);
        if (!parsed) return;
        await this.processor.processSyncJob(parsed.syncJobId, this.workerId);
      },
      {
        connection: workerConnection,
        prefix: this.prefix,
        concurrency: WORKER_CONCURRENCY,
      },
    );
    this.syncWorker.on('error', (err) => {
      this.logger.warn(`Sync worker Redis error: ${err.message}`);
    });

    this.maintenanceQueue = new Queue(OTA_SYNC_MAINTENANCE_QUEUE, {
      connection: producerConnection,
      prefix: this.prefix,
      defaultJobOptions: { removeOnComplete: true, removeOnFail: true },
    });
    this.maintenanceQueue.on('error', (err) => {
      this.logger.warn(`Maintenance queue Redis error: ${err.message}`);
    });

    this.maintenanceWorker = new Worker(
      OTA_SYNC_MAINTENANCE_QUEUE,
      async (job) => {
        if (job.name === RELAY_SCHEDULER_ID) {
          await this.relay.runRelayTick();
        } else if (job.name === REAPER_SCHEDULER_ID) {
          await this.reaper.runReaperTick();
        }
      },
      {
        connection: workerConnection,
        prefix: this.prefix,
        concurrency: 2,
      },
    );
    this.maintenanceWorker.on('error', (err) => {
      this.logger.warn(`Maintenance worker Redis error: ${err.message}`);
    });

    const registered = await this.registerMaintenanceSchedulers();
    if (!registered) {
      this.scheduleMaintenanceRegistrationRetry();
    }

    this.logger.log(`OTA sync worker started (workerId=${this.workerId}, prefix=${this.prefix})`);
  }

  /**
   * Registers the relay and reaper BullMQ job schedulers. Uses idempotent
   * `upsertJobScheduler` so retries never create duplicate schedulers.
   */
  async registerMaintenanceSchedulers(): Promise<boolean> {
    if (this.destroyed || !this.maintenanceQueue) return false;
    try {
      await this.maintenanceQueue.upsertJobScheduler(
        RELAY_SCHEDULER_ID,
        { every: RELAY_INTERVAL_MS },
        { name: RELAY_SCHEDULER_ID, data: {} },
      );
      await this.maintenanceQueue.upsertJobScheduler(
        REAPER_SCHEDULER_ID,
        { every: REAPER_INTERVAL_MS },
        { name: REAPER_SCHEDULER_ID, data: {} },
      );
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to register maintenance schedulers';
      this.logger.warn(`Could not register maintenance schedulers: ${msg}`);
      return false;
    }
  }

  private scheduleMaintenanceRegistrationRetry(): void {
    if (this.destroyed || this.schedulerRetryTimer) return;
    this.schedulerRetryTimer = setTimeout(async () => {
      this.schedulerRetryTimer = undefined;
      if (this.destroyed) return;
      const ok = await this.registerMaintenanceSchedulers();
      if (!ok) this.scheduleMaintenanceRegistrationRetry();
    }, SCHEDULER_RETRY_MS);
    this.schedulerRetryTimer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    this.destroyed = true;
    if (this.schedulerRetryTimer) {
      clearTimeout(this.schedulerRetryTimer);
      this.schedulerRetryTimer = undefined;
    }
    await Promise.allSettled([
      this.syncWorker?.close(),
      this.maintenanceWorker?.close(),
      this.maintenanceQueue?.close(),
    ]);
  }
}

