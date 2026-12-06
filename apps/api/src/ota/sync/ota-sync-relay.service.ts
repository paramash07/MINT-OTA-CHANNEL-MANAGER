import { Injectable, Logger } from '@nestjs/common';
import { buildOtaSyncJobData, otaSyncDeliveryJobId } from '../../queue/queue.constants';
import { OTA_SYNC_DELIVERY_OPTIONS, OtaSyncQueue } from '../../queue/queue.module';
import { OtaSyncRecorderService } from '../ota-sync-recorder.service';

const DEFAULT_RELAY_BATCH_SIZE = 100;

@Injectable()
export class OtaSyncRelayService {
  private readonly logger = new Logger(OtaSyncRelayService.name);

  constructor(
    private readonly recorder: OtaSyncRecorderService,
    private readonly syncQueue: OtaSyncQueue,
  ) {}

  async runRelayTick(
    now: Date = new Date(),
    batchSize: number = DEFAULT_RELAY_BATCH_SIZE,
  ): Promise<{ dueCount: number; enqueuedCount: number }> {
    const dueJobs = await this.recorder.listFairDueJobs(now, batchSize);
    let enqueuedCount = 0;

    for (const job of dueJobs) {
      const nextAttempt = job.attemptCount + 1;
      try {
        await this.syncQueue.queue.add(
          'sync',
          buildOtaSyncJobData(job.id),
          {
            ...OTA_SYNC_DELIVERY_OPTIONS,
            jobId: otaSyncDeliveryJobId(job.id, nextAttempt),
          },
        );
        enqueuedCount += 1;
      } catch (error) {
        // PostgreSQL remains the source of truth; if Redis is unavailable, leave
        // the job QUEUED in PostgreSQL so a subsequent relay tick can deliver it.
        const msg = error instanceof Error ? error.message : 'Redis unavailable';
        this.logger.warn(`Relay failed to enqueue syncJobId=${job.id}: ${msg}`);
        break;
      }
    }

    return { dueCount: dueJobs.length, enqueuedCount };
  }
}

