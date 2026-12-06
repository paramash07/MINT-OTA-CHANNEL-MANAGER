import { Injectable, Logger } from '@nestjs/common';
import { OtaSyncRecorderService } from '../ota-sync-recorder.service';

const DEFAULT_REAPER_BATCH_SIZE = 100;

@Injectable()
export class OtaSyncReaperService {
  private readonly logger = new Logger(OtaSyncReaperService.name);

  constructor(private readonly recorder: OtaSyncRecorderService) {}

  async runReaperTick(
    now: Date = new Date(),
    batchSize: number = DEFAULT_REAPER_BATCH_SIZE,
  ): Promise<{ expiredCount: number; recoveredCount: number }> {
    const expiredIds = await this.recorder.listExpiredLeases(now, batchSize);
    let recoveredCount = 0;

    for (const jobId of expiredIds) {
      try {
        const recovered = await this.recorder.recoverExpiredLease(jobId, { now });
        if (recovered) recoveredCount += 1;
      } catch (error) {
        const msg = error instanceof Error ? error.message : 'Unexpected reaper error';
        this.logger.warn(`Failed to recover expired lease for syncJobId=${jobId}: ${msg}`);
      }
    }

    return { expiredCount: expiredIds.length, recoveredCount };
  }
}

