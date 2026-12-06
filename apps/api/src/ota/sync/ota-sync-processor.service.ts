import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { OtaSyncJob } from '@prisma/client';
import { isSyncJobId } from '../../queue/queue.constants';
import { CredentialHandle } from '../adapters/core/credential-handle';
import { NoNetworkHttpTransport, OtaHttpTransport } from '../adapters/core/http-transport';
import { OtaAdapterError } from '../adapters/core/ota-adapter-error';
import { OtaAdapterRegistry } from '../adapters/ota-adapter-registry';
import { OtaCredentialAccessService } from '../ota-credential-access.service';
import { OtaMappingResolverService } from '../ota-mapping-resolver.service';
import { summarizeAvailability, SyncPayloadSummary, withPushOutcome } from '../ota-sync-payload';
import { AttemptFence, ClaimRefusal, OtaSyncRecorderError, OtaSyncRecorderService } from '../ota-sync-recorder.service';
import { toLocalDateString, validateSyncRange } from './sync-range';
import { ATTEMPT_DEADLINE_MS, LEASE_MS } from './sync-timing';

export const OTA_HTTP_TRANSPORT = 'MINT_OTA_HTTP_TRANSPORT';

export type ProcessSyncJobOutcome =
  | { status: 'SKIPPED'; reason: ClaimRefusal | 'INVALID_JOB_ID' }
  | { status: 'CANCELLED'; job: OtaSyncJob; code: string }
  | { status: 'SUCCEEDED'; job: OtaSyncJob }
  | { status: 'FAILED'; job: OtaSyncJob; code: string }
  | { status: 'LOST_LEASE'; jobId: string };

@Injectable()
export class OtaSyncProcessorService {
  private readonly logger = new Logger(OtaSyncProcessorService.name);
  private readonly transport: OtaHttpTransport;

  constructor(
    private readonly recorder: OtaSyncRecorderService,
    private readonly mappingResolver: OtaMappingResolverService,
    private readonly credentialAccess: OtaCredentialAccessService,
    private readonly adapterRegistry: OtaAdapterRegistry,
    @Optional() @Inject(OTA_HTTP_TRANSPORT) transport?: OtaHttpTransport,
  ) {
    this.transport = transport ?? new NoNetworkHttpTransport();
  }

  async processSyncJob(syncJobId: string, leaseOwner: string): Promise<ProcessSyncJobOutcome> {
    if (!isSyncJobId(syncJobId)) {
      this.logger.warn('Ignoring BullMQ delivery with invalid syncJobId');
      return { status: 'SKIPPED', reason: 'INVALID_JOB_ID' };
    }

    const claim = await this.recorder.claimJob(syncJobId, { leaseOwner, leaseMs: LEASE_MS });
    if (!claim.claimed) {
      return { status: 'SKIPPED', reason: claim.reason };
    }

    const job = claim.job;
    const fence: AttemptFence = { attemptCount: job.attemptCount, leaseOwner };

    // Rate publication is blocked until Phase 10 pricing approval exists.
    if (job.direction !== 'OUTBOUND' || job.entityType !== 'INVENTORY') {
      const code = job.entityType === 'RATE' ? 'OTA_RATE_PUSH_BLOCKED' : 'OTA_SYNC_ENTITY_NOT_ALLOWED';
      return this.safeCancel(job, fence, code, 'Only outbound inventory synchronization is permitted in this release');
    }

    const range =
      job.rangeStart && job.rangeEnd
        ? validateSyncRange({ from: toLocalDateString(job.rangeStart), to: toLocalDateString(job.rangeEnd) })
        : ({ ok: false, error: 'INVALID_DATE' } as const);
    if (!range.ok) {
      return this.safeCancel(job, fence, 'OTA_SYNC_INVALID_RANGE', `Invalid or missing sync range: ${range.error}`);
    }

    // Revalidate tenant, property, account, and property mapping before processing.
    const scopeRes = await this.mappingResolver.resolveScope({
      tenantId: job.tenantId,
      propertyId: job.propertyId,
      accountId: job.accountId,
    });
    if (!scopeRes.ok) {
      const blocker = scopeRes.blockers[0] ?? 'ACCOUNT_NOT_FOUND';
      return this.safeCancel(job, fence, `OTA_${blocker}`, `Sync prerequisites failed: ${scopeRes.blockers.join(', ')}`);
    }

    let summary: SyncPayloadSummary | undefined;
    let credentials: CredentialHandle | undefined;

    try {
      const availability = await this.mappingResolver.buildAvailabilityUpdates(scopeRes.scope, {
        from: range.from,
        to: range.to,
      });
      summary = summarizeAvailability(availability.updates, availability.skippedRooms.length);

      if (availability.updates.length === 0) {
        return this.safeCancel(
          job,
          fence,
          'OTA_NO_ACTIVE_ROOM_MAPPINGS',
          'No active room mappings or inventory days found for the requested range',
        );
      }

      credentials = await this.credentialAccess.openCredentials({
        tenantId: job.tenantId,
        propertyId: job.propertyId,
        accountId: job.accountId,
      });

      const adapter = this.adapterRegistry.resolve(scopeRes.scope.providerCode);
      const capability = this.adapterRegistry.requireCapability(adapter, 'availabilityPush');

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), ATTEMPT_DEADLINE_MS);
      try {
        const pushResult = await capability.pushAvailability(
          {
            tenantId: job.tenantId,
            propertyId: job.propertyId,
            accountId: job.accountId,
            providerCode: scopeRes.scope.providerCode,
            externalPropertyId: scopeRes.scope.externalPropertyId,
            correlationId: job.id,
            credentials,
            transport: this.transport,
            signal: controller.signal,
          },
          availability.updates,
        );
        const finalSummary = withPushOutcome(summary, pushResult);
        const updated = await this.recorder.completeAttempt(
          job.tenantId,
          job.id,
          { kind: 'SUCCEEDED', summary: finalSummary },
          {},
          fence,
        );
        return { status: 'SUCCEEDED', job: updated };
      } finally {
        clearTimeout(timer);
      }
    } catch (error) {
      const adapterError = this.classifyError(error);
      try {
        const updated = await this.recorder.completeAttempt(
          job.tenantId,
          job.id,
          { kind: 'FAILED', error: adapterError, summary },
          {},
          fence,
        );
        return { status: 'FAILED', job: updated, code: adapterError.code };
      } catch (completeErr) {
        if (completeErr instanceof OtaSyncRecorderError && completeErr.code === 'OTA_SYNC_JOB_NOT_RUNNING') {
          this.logger.warn(`Lost lease before recording failure for syncJobId=${job.id}`);
          return { status: 'LOST_LEASE', jobId: job.id };
        }
        throw completeErr;
      }
    } finally {
      credentials?.dispose();
    }
  }

  private async safeCancel(
    job: OtaSyncJob,
    fence: AttemptFence,
    code: string,
    message: string,
  ): Promise<ProcessSyncJobOutcome> {
    try {
      const updated = await this.recorder.cancelAttempt(job.tenantId, job.id, fence, { code, message });
      return { status: 'CANCELLED', job: updated, code };
    } catch (err) {
      if (err instanceof OtaSyncRecorderError && err.code === 'OTA_SYNC_JOB_NOT_RUNNING') {
        this.logger.warn(`Lost lease before cancelling syncJobId=${job.id}`);
        return { status: 'LOST_LEASE', jobId: job.id };
      }
      throw err;
    }
  }

  private classifyError(error: unknown): OtaAdapterError {
    if (error instanceof OtaAdapterError) return error;
    if (error instanceof Error && error.name === 'AbortError') {
      return new OtaAdapterError('TIMEOUT', 'OTA sync attempt exceeded deadline', { code: 'OTA_ATTEMPT_TIMEOUT' });
    }
    const message = error instanceof Error ? error.message : 'Unexpected OTA sync worker error';
    return new OtaAdapterError('UNKNOWN', message, { code: 'OTA_SYNC_UNEXPECTED_ERROR' });
  }
}
