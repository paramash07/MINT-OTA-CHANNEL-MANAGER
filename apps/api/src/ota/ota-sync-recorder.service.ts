import { Injectable } from '@nestjs/common';
import { OtaSyncDirection, OtaSyncEntityType, OtaSyncJob, OtaSyncJobStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { PushResult } from './adapters/core/normalized-types';
import { OtaAdapterError, sanitizeErrorCode, sanitizeErrorMessage } from './adapters/core/ota-adapter-error';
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
import { validateSyncRange } from './sync/sync-range';
import { MAX_LEASE_MS, MIN_LEASE_MS } from './sync/sync-timing';

// Durable record of OTA sync intent and attempts (Phase 8E).
//
// Uses the Phase 8A tables as designed: `ota_sync_jobs` (one row per idempotent
// intent) and `ota_sync_history` (one immutable row per attempt). Only identifiers,
// hashes, statuses and redacted summaries are stored. The payload itself is not
// persisted and is never placed in Redis; a Phase 8F worker rebuilds it from current
// MINT state using the range stored on the job. This service never updates OTA
// account health fields. Phase 8F adds range jobs, leased claims with per-account
// serialization, fenced completion, cancellation and lease recovery.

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

/** Phase 8F range job: the worker rebuilds the payload for this range when it runs. */
export interface RangeJobInput extends OtaAccountScope {
  /** Rate publication is blocked; only inventory (availability) ranges are accepted. */
  entityType: 'INVENTORY';
  range: { from: string; to: string };
  maxAttempts?: number;
}

/** Identifies the attempt a worker claimed; stale workers no longer match it. */
export interface AttemptFence {
  attemptCount: number;
  leaseOwner: string;
}

export interface ClaimOptions {
  leaseOwner: string;
  leaseMs: number;
  now?: Date;
}

export type ClaimRefusal = 'NOT_FOUND' | 'NOT_OUTBOUND' | 'NOT_QUEUED' | 'NOT_DUE' | 'ATTEMPTS_EXHAUSTED' | 'ACCOUNT_BUSY';

export type ClaimResult = { claimed: true; job: OtaSyncJob } | { claimed: false; reason: ClaimRefusal };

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
  | 'OTA_SYNC_JOB_NOT_RUNNING'
  | 'OTA_SYNC_INVALID_RANGE'
  | 'OTA_SYNC_INVALID_LEASE'
  | 'OTA_SYNC_ENTITY_NOT_ALLOWED';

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

    await this.assertRecordableScope(input);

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

  /**
   * Atomically moves a QUEUED job to RUNNING and increments its attempt count.
   * Phase 8E outbound primitive: it takes no lease and does not check
   * `nextAttemptAt`. Phase 8F workers must use `claimJob` instead.
   */
  async startAttempt(tenantId: string, jobId: string): Promise<OtaSyncJob> {
    const claimed = await this.prisma.otaSyncJob.updateMany({
      where: { id: jobId, tenantId, direction: 'OUTBOUND', status: { in: CLAIMABLE } },
      data: { status: 'RUNNING', attemptCount: { increment: 1 }, lastAttemptAt: new Date() },
    });
    if (claimed.count !== 1) throw new OtaSyncRecorderError('OTA_SYNC_JOB_NOT_CLAIMABLE');
    return this.prisma.otaSyncJob.findFirstOrThrow({ where: { id: jobId, tenantId } });
  }

  /**
   * Writes the immutable history row for the running attempt and moves the job on:
   * SUCCEEDED, back to QUEUED with a backoff, FAILED (permanent) or DEAD_LETTERED.
   * The lease is always cleared, because a lease may only exist on a RUNNING job.
   *
   * Phase 8F workers pass `fence` (the attempt number and lease owner they claimed
   * with): if the lease expired and the job was recovered or re-claimed meanwhile,
   * the fence no longer matches and the stale worker cannot overwrite the newer
   * attempt. Without `fence` the Phase 8E behavior is unchanged.
   */
  async completeAttempt(
    tenantId: string,
    jobId: string,
    outcome: AttemptOutcome,
    retryOptions: Omit<RetryPolicyOptions, 'maxAttempts'> = {},
    fence?: AttemptFence,
  ): Promise<OtaSyncJob> {
    return this.prisma.$transaction(async (tx) => {
      const job = await tx.otaSyncJob.findFirst({
        where: {
          id: jobId,
          tenantId,
          status: 'RUNNING',
          direction: 'OUTBOUND',
          ...(fence ? { attemptCount: fence.attemptCount, leaseOwner: fence.leaseOwner } : {}),
        },
      });
      if (!job) throw new OtaSyncRecorderError('OTA_SYNC_JOB_NOT_RUNNING');
      return this.finishAttempt(tx, job, outcome, retryOptions, new Date());
    });
  }

  // ---------------------------------------------------------------------------
  // Phase 8F: range jobs, claims, cancellation and lease recovery
  // ---------------------------------------------------------------------------

  /**
   * Requests a sync of a date range for one account (Phase 8F manual sync).
   *
   * The range is stored on the job so a worker can rebuild the payload from current
   * MINT data using only the job row. A request is merged into an existing QUEUED job
   * for the same account, entity and range (it will read the newest data when it
   * runs). It is never merged into a RUNNING job, which may already have read older
   * data: a new QUEUED job is created instead and runs after it (per-account
   * serialization). Concurrent identical requests compute the same generation; the
   * unique `(tenantId, idempotencyKey)` index admits one and the others return it.
   *
   * Only INVENTORY is accepted: rate publication stays blocked until a persisted
   * pricing approval exists (Phase 8F decision).
   */
  async requestRangeJob(input: RangeJobInput): Promise<RecordJobResult> {
    const maxAttempts = input.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
    if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > MAX_ALLOWED_ATTEMPTS) {
      throw new OtaSyncRecorderError('OTA_SYNC_INVALID_MAX_ATTEMPTS');
    }
    if ((input.entityType as string) !== 'INVENTORY') throw new OtaSyncRecorderError('OTA_SYNC_ENTITY_NOT_ALLOWED');
    const range = validateSyncRange(input.range);
    if (!range.ok) throw new OtaSyncRecorderError('OTA_SYNC_INVALID_RANGE');

    await this.assertRecordableScope(input);

    const descriptor = { kind: 'RANGE', entityType: input.entityType, from: range.from, to: range.to };
    const hash = payloadHash(descriptor);
    const contentKey = buildIdempotencyKey({
      tenantId: input.tenantId,
      accountId: input.accountId,
      direction: 'OUTBOUND',
      entityType: input.entityType,
      scopeKey: `range:${range.from}..${range.to}`,
      payloadHash: hash,
    });

    for (let attempt = 0; attempt < MAX_RECORD_ATTEMPTS; attempt += 1) {
      const prior = await this.prisma.otaSyncJob.findMany({
        where: { tenantId: input.tenantId, idempotencyKey: { startsWith: `${contentKey}:g` } },
        orderBy: { createdAt: 'desc' },
      });
      const queued = prior.find((job) => job.status === 'QUEUED');
      if (queued) return { job: queued, duplicate: true };

      const generation =
        prior.reduce((max, job) => Math.max(max, idempotencyGeneration(job.idempotencyKey, contentKey) ?? -1), -1) + 1;

      try {
        const job = await this.prisma.otaSyncJob.create({
          data: {
            tenantId: input.tenantId,
            accountId: input.accountId,
            propertyId: input.propertyId,
            direction: 'OUTBOUND',
            entityType: input.entityType,
            idempotencyKey: jobIdempotencyKey(contentKey, generation),
            payloadHash: hash,
            status: 'QUEUED',
            maxAttempts,
            nextAttemptAt: new Date(),
            rangeStart: range.fromDate,
            rangeEnd: range.toDate,
          },
        });
        return { job, duplicate: false };
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') continue;
        throw error;
      }
    }
    throw new OtaSyncRecorderError('OTA_SYNC_RECORD_CONTENTION');
  }

  /**
   * Claims a job for one attempt (Phase 8F workers). The job is loaded by id only; its
   * tenant, property and account come from the stored row, never from the caller.
   *
   * Inside one transaction: the job must be QUEUED, due (`nextAttemptAt <= now`) and
   * below its attempt limit; the account row is locked (`FOR UPDATE`) so claims for
   * the same account are serialized, and the claim is refused while another job of
   * that account is RUNNING. On success the job becomes RUNNING with attempt + 1 and a
   * lease (`leaseOwner`, `leaseExpiresAt`).
   */
  async claimJob(syncJobId: string, options: ClaimOptions): Promise<ClaimResult> {
    const leaseOwner = validateLeaseOwner(options.leaseOwner);
    const leaseMs = options.leaseMs;
    if (!Number.isInteger(leaseMs) || leaseMs < MIN_LEASE_MS || leaseMs > MAX_LEASE_MS) {
      throw new OtaSyncRecorderError('OTA_SYNC_INVALID_LEASE');
    }
    const now = options.now ?? new Date();

    return this.prisma.$transaction(async (tx) => {
      const job = await tx.otaSyncJob.findUnique({ where: { id: syncJobId } });
      if (!job) return { claimed: false, reason: 'NOT_FOUND' } as const;
      if (job.direction !== 'OUTBOUND') return { claimed: false, reason: 'NOT_OUTBOUND' } as const;
      if (job.status !== 'QUEUED') return { claimed: false, reason: 'NOT_QUEUED' } as const;
      if (job.nextAttemptAt && job.nextAttemptAt.getTime() > now.getTime()) {
        return { claimed: false, reason: 'NOT_DUE' } as const;
      }
      if (job.attemptCount >= job.maxAttempts) {
        // Should not happen (the retry policy dead-letters first); never run it again.
        await tx.otaSyncJob.updateMany({
          where: { id: job.id, tenantId: job.tenantId, direction: 'OUTBOUND', status: 'QUEUED', attemptCount: job.attemptCount },
          data: { status: 'DEAD_LETTERED', nextAttemptAt: null, lastErrorCode: 'OTA_SYNC_ATTEMPTS_EXHAUSTED' },
        });
        return { claimed: false, reason: 'ATTEMPTS_EXHAUSTED' } as const;
      }

      // Per-account serialization: concurrent claims for one account queue up here.
      const locked = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
        SELECT "id" FROM "ota_channel_accounts"
        WHERE "tenantId" = ${job.tenantId}::uuid AND "id" = ${job.accountId}::uuid
        FOR UPDATE`);
      if (locked.length === 0) return { claimed: false, reason: 'NOT_FOUND' } as const;

      const busy = await tx.otaSyncJob.count({
        where: { tenantId: job.tenantId, accountId: job.accountId, direction: 'OUTBOUND', status: 'RUNNING', id: { not: job.id } },
      });
      if (busy > 0) return { claimed: false, reason: 'ACCOUNT_BUSY' } as const;

      const claimed = await tx.otaSyncJob.updateMany({
        where: { id: job.id, tenantId: job.tenantId, direction: 'OUTBOUND', status: 'QUEUED', attemptCount: job.attemptCount },
        data: {
          status: 'RUNNING',
          attemptCount: { increment: 1 },
          lastAttemptAt: now,
          leaseOwner,
          leaseExpiresAt: new Date(now.getTime() + leaseMs),
        },
      });
      if (claimed.count !== 1) return { claimed: false, reason: 'NOT_QUEUED' } as const;

      const running = await tx.otaSyncJob.findUniqueOrThrow({ where: { id: job.id } });
      return { claimed: true, job: running } as const;
    });
  }

  /**
   * Ends a claimed attempt without contacting the provider, e.g. because the tenant
   * was suspended or the account disabled after the request. The job becomes
   * CANCELLED (not retried), one history row records the reason, and the lease is
   * cleared. Fenced like `completeAttempt`.
   */
  async cancelAttempt(
    tenantId: string,
    jobId: string,
    fence: AttemptFence,
    reason: { code: string; message: string },
  ): Promise<OtaSyncJob> {
    return this.prisma.$transaction(async (tx) => {
      const job = await tx.otaSyncJob.findFirst({
        where: { id: jobId, tenantId, direction: 'OUTBOUND', status: 'RUNNING', attemptCount: fence.attemptCount, leaseOwner: fence.leaseOwner },
      });
      if (!job) throw new OtaSyncRecorderError('OTA_SYNC_JOB_NOT_RUNNING');

      const now = new Date();
      const errorCode = sanitizeErrorCode(reason.code);
      const updated = await tx.otaSyncJob.updateMany({
        where: { id: job.id, tenantId, direction: 'OUTBOUND', status: 'RUNNING', attemptCount: job.attemptCount, leaseOwner: job.leaseOwner },
        data: { status: 'CANCELLED', nextAttemptAt: null, lastErrorCode: errorCode, leaseOwner: null, leaseExpiresAt: null },
      });
      if (updated.count !== 1) throw new OtaSyncRecorderError('OTA_SYNC_JOB_NOT_RUNNING');

      await tx.otaSyncHistory.create({
        data: {
          tenantId,
          accountId: job.accountId,
          propertyId: job.propertyId,
          jobId: job.id,
          direction: job.direction,
          entityType: job.entityType,
          idempotencyKey: job.idempotencyKey,
          status: 'CANCELLED',
          attemptCount: job.attemptCount,
          errorCode,
          errorMessage: sanitizeErrorMessage(reason.message),
          payloadSummaryJson: Prisma.JsonNull,
          startedAt: job.lastAttemptAt ?? now,
          completedAt: now,
        },
      });
      return tx.otaSyncJob.findUniqueOrThrow({ where: { id: job.id } });
    });
  }

  /**
   * Recovers a RUNNING job whose lease has expired (its worker crashed or hung). The
   * lost attempt is recorded as a TRANSIENT failure (`OTA_WORKER_LEASE_EXPIRED`) and
   * the normal retry policy applies: back to QUEUED with a backoff, or DEAD_LETTERED
   * once attempts are exhausted. The lease is cleared. Returns null when the job is
   * not (or no longer) RUNNING with an expired lease.
   */
  async recoverExpiredLease(
    syncJobId: string,
    options: { now?: Date; retryOptions?: Omit<RetryPolicyOptions, 'maxAttempts'> } = {},
  ): Promise<OtaSyncJob | null> {
    const now = options.now ?? new Date();
    return this.prisma.$transaction(async (tx) => {
      const job = await tx.otaSyncJob.findUnique({ where: { id: syncJobId } });
      if (!job || job.direction !== 'OUTBOUND' || job.status !== 'RUNNING' || !job.leaseExpiresAt || job.leaseExpiresAt.getTime() > now.getTime()) {
        return null;
      }
      const error = new OtaAdapterError('TRANSIENT', 'The worker lease expired before the attempt completed', {
        code: 'OTA_WORKER_LEASE_EXPIRED',
      });
      try {
        return await this.finishAttempt(tx, job, { kind: 'FAILED', error }, options.retryOptions ?? {}, now);
      } catch (e) {
        // The worker finished (or another reaper recovered it) in the meantime.
        if (e instanceof OtaSyncRecorderError && e.code === 'OTA_SYNC_JOB_NOT_RUNNING') return null;
        throw e;
      }
    });
  }

  /** Ids of QUEUED jobs that are due, oldest first (relay; system context, all tenants). */
  async listDueJobs(now: Date, limit: number): Promise<{ id: string; attemptCount: number }[]> {
    return this.prisma.otaSyncJob.findMany({
      where: { direction: 'OUTBOUND', status: 'QUEUED', OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }] },
      orderBy: { nextAttemptAt: 'asc' },
      take: limit,
      select: { id: true, attemptCount: true },
    });
  }

  /**
   * Fair relay selection: at most one due QUEUED job per idle account, oldest first.
   * Skipping busy accounts and capping to one job per account prevents a single
   * account's backlog from starving other tenants (M2).
   */
  async listFairDueJobs(now: Date, limit: number): Promise<{ id: string; attemptCount: number }[]> {
    const take = Math.max(1, Math.min(Math.trunc(limit) || 100, 1000));
    return this.prisma.$queryRaw<{ id: string; attemptCount: number }[]>(Prisma.sql`
      SELECT j."id", j."attemptCount"
      FROM (
        SELECT DISTINCT ON (q."accountId")
          q."id",
          q."attemptCount",
          q."nextAttemptAt",
          q."createdAt"
        FROM "ota_sync_jobs" q
        WHERE q."direction" = 'OUTBOUND' AND q."status" = 'QUEUED'
          AND (q."nextAttemptAt" IS NULL OR q."nextAttemptAt" <= ${now})
          AND NOT EXISTS (
            SELECT 1
            FROM "ota_sync_jobs" r
            WHERE r."tenantId" = q."tenantId"
              AND r."accountId" = q."accountId"
              AND r."direction" = 'OUTBOUND' AND r."status" = 'RUNNING'
          )
        ORDER BY q."accountId", q."nextAttemptAt" ASC NULLS FIRST, q."createdAt" ASC
      ) j
      ORDER BY j."nextAttemptAt" ASC NULLS FIRST, j."createdAt" ASC
      LIMIT ${take}
    `);
  }

  /** Ids of RUNNING jobs whose lease has expired (reaper; system context, all tenants). */
  async listExpiredLeases(now: Date, limit: number): Promise<string[]> {
    const rows = await this.prisma.otaSyncJob.findMany({
      where: { direction: 'OUTBOUND', status: 'RUNNING', leaseExpiresAt: { lt: now } },
      orderBy: { leaseExpiresAt: 'asc' },
      take: limit,
      select: { id: true },
    });
    return rows.map((r) => r.id);
  }

  // ---------------------------------------------------------------------------

  private async assertRecordableScope(scope: OtaAccountScope): Promise<void> {
    // ota_sync_jobs binds the account to the tenant only, so the property is checked here.
    const account = await this.prisma.otaChannelAccount.findFirst({
      where: { id: scope.accountId, tenantId: scope.tenantId, propertyId: scope.propertyId },
      select: { id: true, tenant: { select: { status: true } }, property: { select: { isActive: true } } },
    });
    if (!account) throw new OtaSyncRecorderError('OTA_SYNC_ACCOUNT_SCOPE');
    if (account.tenant.status === 'SUSPENDED') throw new OtaSyncRecorderError('OTA_SYNC_TENANT_SUSPENDED');
    if (!account.property.isActive) throw new OtaSyncRecorderError('OTA_SYNC_PROPERTY_INACTIVE');
  }

  /** Shared end of a RUNNING attempt: retry decision, guarded update (clears the lease), history row. */
  private async finishAttempt(
    tx: Prisma.TransactionClient,
    job: OtaSyncJob,
    outcome: AttemptOutcome,
    retryOptions: Omit<RetryPolicyOptions, 'maxAttempts'>,
    now: Date,
  ): Promise<OtaSyncJob> {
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

    // Guarded on status + attempt count + lease owner, so a concurrent or stale
    // completion cannot double-apply or overwrite a newer attempt.
    const updated = await tx.otaSyncJob.updateMany({
      where: {
        id: job.id,
        tenantId: job.tenantId,
        direction: 'OUTBOUND',
        status: 'RUNNING',
        attemptCount: job.attemptCount,
        leaseOwner: job.leaseOwner,
      },
      data: { status: jobStatus, nextAttemptAt, lastErrorCode: errorCode, leaseOwner: null, leaseExpiresAt: null },
    });
    if (updated.count !== 1) throw new OtaSyncRecorderError('OTA_SYNC_JOB_NOT_RUNNING');

    const summary = sanitizeSummary(outcome.summary);
    await tx.otaSyncHistory.create({
      data: {
        tenantId: job.tenantId,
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

    return tx.otaSyncJob.findFirstOrThrow({ where: { id: job.id, tenantId: job.tenantId } });
  }
}

function validateLeaseOwner(value: string): string {
  const owner = typeof value === 'string' ? value.trim() : '';
  if (!owner || owner.length > 100) throw new OtaSyncRecorderError('OTA_SYNC_INVALID_LEASE');
  return owner;
}
