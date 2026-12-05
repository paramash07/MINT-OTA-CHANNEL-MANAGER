import { Injectable } from '@nestjs/common';
import { OtaSyncDirection, OtaSyncEntityType, OtaSyncJob, OtaSyncJobStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { PushResult } from './adapters/core/normalized-types';
import { OtaAdapterError } from './adapters/core/ota-adapter-error';
import { decideRetry, DEFAULT_MAX_ATTEMPTS, RetryPolicyOptions } from './adapters/core/retry-policy';
import { OtaAccountScope } from './ota-credential-access.service';
import {
  buildIdempotencyKey,
  idempotencyGeneration,
  jobIdempotencyKey,
  payloadHash,
  sanitizeSummary,
  SyncPayloadSummary,
  withPushOutcome,
} from './ota-sync-payload';

// Durable record of OTA sync intent and attempts (Phase 8E).
//
// Uses the Phase 8A tables as designed: `ota_sync_jobs` (one row per idempotent
// intent) and `ota_sync_history` (one immutable row per attempt). Only identifiers,
// hashes, statuses and redacted summaries are stored. The payload itself is not
// persisted and is never placed in Redis; a worker (proposed Phase 8F) rebuilds it
// from current MINT state. This service never updates OTA account health fields.

export interface RecordJobInput extends OtaAccountScope {
  direction: OtaSyncDirection;
  entityType: OtaSyncEntityType;
  /** Optional reference, e.g. a room type id; at most 150 characters. */
  entityId?: string;
  /** Describes what the payload covers (e.g. `2027-01-01..2027-01-31`). */
  scopeKey: string;
  /** Hashed only; never stored. */
  payload: unknown;
  maxAttempts?: number;
}

export interface RecordJobResult {
  job: OtaSyncJob;
  /** True when an identical job already existed (idempotent replay). */
  duplicate: boolean;
}

export type AttemptOutcome =
  | { kind: 'SUCCEEDED'; httpStatus?: number; summary?: SyncPayloadSummary }
  | { kind: 'FAILED'; error: OtaAdapterError; summary?: SyncPayloadSummary };

const CLAIMABLE: OtaSyncJobStatus[] = ['QUEUED'];
/** Jobs that still represent pending work; identical content is deduplicated against these only. */
const ACTIVE: OtaSyncJobStatus[] = ['QUEUED', 'RUNNING'];
/** Upper bound for a job's `maxAttempts` (the default policy uses 5). */
export const MAX_ALLOWED_ATTEMPTS = 10;
/** Bounded re-reads when concurrent calls race for the same generation. */
const MAX_RECORD_ATTEMPTS = 5;

export type OtaSyncRecorderErrorCode =
  | 'OTA_SYNC_ACCOUNT_SCOPE'
  | 'OTA_SYNC_TENANT_SUSPENDED'
  | 'OTA_SYNC_PROPERTY_INACTIVE'
  | 'OTA_SYNC_INVALID_MAX_ATTEMPTS'
  | 'OTA_SYNC_RECORD_CONTENTION'
  | 'OTA_SYNC_JOB_NOT_CLAIMABLE'
  | 'OTA_SYNC_JOB_NOT_RUNNING';

export class OtaSyncRecorderError extends Error {
  constructor(readonly code: OtaSyncRecorderErrorCode) {
    super(code);
    this.name = 'OtaSyncRecorderError';
  }
}

/** Converts a push result into an attempt outcome. Rejected items are permanent. */
export function outcomeFromPushResult(result: PushResult, summary: SyncPayloadSummary): AttemptOutcome {
  const withOutcome = withPushOutcome(summary, result);
  if ((withOutcome.rejected ?? 0) === 0) return { kind: 'SUCCEEDED', summary: withOutcome };
  return {
    kind: 'FAILED',
    summary: withOutcome,
    error: new OtaAdapterError('VALIDATION', `${withOutcome.rejected} item(s) were rejected by the provider`, {
      code: 'OTA_ITEMS_REJECTED',
    }),
  };
}

@Injectable()
export class OtaSyncRecorderService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Records an idempotent sync intent.
   *
   * Identical content is a duplicate only while a job for it is still active (QUEUED
   * or RUNNING); that job is returned. After a terminal outcome (SUCCEEDED, FAILED,
   * CANCELLED, DEAD_LETTERED) the same content is recorded as a new job with the next
   * generation, so a legitimate repeat (e.g. a value changed back, or a fixed failure)
   * is never blocked. Concurrent identical calls compute the same generation; the
   * unique `(tenantId, idempotencyKey)` index admits one, and the others re-read and
   * return it as a duplicate.
   */
  async recordJob(input: RecordJobInput): Promise<RecordJobResult> {
    const maxAttempts = input.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
    if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > MAX_ALLOWED_ATTEMPTS) {
      throw new OtaSyncRecorderError('OTA_SYNC_INVALID_MAX_ATTEMPTS');
    }

    // ota_sync_jobs binds the account to the tenant only, so the property is checked here.
    const account = await this.prisma.otaChannelAccount.findFirst({
      where: { id: input.accountId, tenantId: input.tenantId, propertyId: input.propertyId },
      select: { id: true, tenant: { select: { status: true } }, property: { select: { isActive: true } } },
    });
    if (!account) throw new OtaSyncRecorderError('OTA_SYNC_ACCOUNT_SCOPE');
    if (account.tenant.status === 'SUSPENDED') throw new OtaSyncRecorderError('OTA_SYNC_TENANT_SUSPENDED');
    if (!account.property.isActive) throw new OtaSyncRecorderError('OTA_SYNC_PROPERTY_INACTIVE');

    const hash = payloadHash(input.payload);
    const contentKey = buildIdempotencyKey({
      tenantId: input.tenantId,
      accountId: input.accountId,
      direction: input.direction,
      entityType: input.entityType,
      scopeKey: input.scopeKey,
      payloadHash: hash,
    });

    for (let attempt = 0; attempt < MAX_RECORD_ATTEMPTS; attempt += 1) {
      const prior = await this.prisma.otaSyncJob.findMany({
        where: { tenantId: input.tenantId, idempotencyKey: { startsWith: `${contentKey}:g` } },
        orderBy: { createdAt: 'desc' },
      });
      const active = prior.find((job) => ACTIVE.includes(job.status));
      if (active) return { job: active, duplicate: true };

      const generation =
        prior.reduce((max, job) => Math.max(max, idempotencyGeneration(job.idempotencyKey, contentKey) ?? -1), -1) + 1;

      try {
        const job = await this.prisma.otaSyncJob.create({
          data: {
            tenantId: input.tenantId,
            accountId: input.accountId,
            propertyId: input.propertyId,
            direction: input.direction,
            entityType: input.entityType,
            entityId: input.entityId?.slice(0, 150) ?? null,
            idempotencyKey: jobIdempotencyKey(contentKey, generation),
            payloadHash: hash,
            status: 'QUEUED',
            maxAttempts,
            nextAttemptAt: new Date(),
          },
        });
        return { job, duplicate: false };
      } catch (error) {
        // A concurrent call created this generation first; re-read and decide again.
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') continue;
        throw error;
      }
    }
    throw new OtaSyncRecorderError('OTA_SYNC_RECORD_CONTENTION');
  }

  /** Atomically moves a QUEUED job to RUNNING and increments its attempt count. */
  async startAttempt(tenantId: string, jobId: string): Promise<OtaSyncJob> {
    const claimed = await this.prisma.otaSyncJob.updateMany({
      where: { id: jobId, tenantId, status: { in: CLAIMABLE } },
      data: { status: 'RUNNING', attemptCount: { increment: 1 }, lastAttemptAt: new Date() },
    });
    if (claimed.count !== 1) throw new OtaSyncRecorderError('OTA_SYNC_JOB_NOT_CLAIMABLE');
    return this.prisma.otaSyncJob.findFirstOrThrow({ where: { id: jobId, tenantId } });
  }

  /**
   * Writes the immutable history row for the running attempt and moves the job on:
   * SUCCEEDED, back to QUEUED with a backoff, FAILED (permanent) or DEAD_LETTERED.
   */
  async completeAttempt(
    tenantId: string,
    jobId: string,
    outcome: AttemptOutcome,
    retryOptions: Omit<RetryPolicyOptions, 'maxAttempts'> = {},
  ): Promise<OtaSyncJob> {
    return this.prisma.$transaction(async (tx) => {
      const job = await tx.otaSyncJob.findFirst({ where: { id: jobId, tenantId, status: 'RUNNING' } });
      if (!job) throw new OtaSyncRecorderError('OTA_SYNC_JOB_NOT_RUNNING');

      const now = new Date();
      let jobStatus: OtaSyncJobStatus;
      let attemptStatus: OtaSyncJobStatus;
      let nextAttemptAt: Date | null = null;
      let errorCode: string | null = null;
      let errorMessage: string | null = null;
      let httpStatus: number | null = null;

      if (outcome.kind === 'SUCCEEDED') {
        jobStatus = 'SUCCEEDED';
        attemptStatus = 'SUCCEEDED';
        httpStatus = outcome.httpStatus ?? null;
      } else {
        errorCode = outcome.error.code;
        errorMessage = outcome.error.message;
        httpStatus = outcome.error.httpStatus ?? null;
        const decision = decideRetry(outcome.error, job.attemptCount, { ...retryOptions, maxAttempts: job.maxAttempts });
        if (decision.action === 'RETRY') {
          jobStatus = 'QUEUED';
          attemptStatus = 'FAILED';
          nextAttemptAt = new Date(now.getTime() + decision.delayMs);
        } else if (decision.action === 'DEAD_LETTER') {
          jobStatus = 'DEAD_LETTERED';
          attemptStatus = 'DEAD_LETTERED';
        } else {
          jobStatus = 'FAILED';
          attemptStatus = 'FAILED';
        }
      }

      // Guarded on status + attempt count so a concurrent completion cannot double-apply.
      const updated = await tx.otaSyncJob.updateMany({
        where: { id: job.id, tenantId, status: 'RUNNING', attemptCount: job.attemptCount },
        data: { status: jobStatus, nextAttemptAt, lastErrorCode: errorCode },
      });
      if (updated.count !== 1) throw new OtaSyncRecorderError('OTA_SYNC_JOB_NOT_RUNNING');

      const summary = sanitizeSummary(outcome.summary);
      await tx.otaSyncHistory.create({
        data: {
          tenantId,
          accountId: job.accountId,
          propertyId: job.propertyId,
          jobId: job.id,
          direction: job.direction,
          entityType: job.entityType,
          idempotencyKey: job.idempotencyKey,
          status: attemptStatus,
          attemptCount: job.attemptCount,
          httpStatus,
          errorCode,
          errorMessage,
          payloadSummaryJson: summary ? (summary as unknown as Prisma.InputJsonValue) : Prisma.JsonNull,
          startedAt: job.lastAttemptAt ?? now,
          completedAt: now,
        },
      });

      return tx.otaSyncJob.findFirstOrThrow({ where: { id: job.id, tenantId } });
    });
  }
}
