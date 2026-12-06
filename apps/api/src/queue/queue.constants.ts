// Queue names, job-data contract and delivery ids for OTA outbound sync (Phase 8F).
//
// PostgreSQL (`ota_sync_jobs`) is the source of truth for every sync job. BullMQ only
// delivers "please look at sync job X" to a worker, so Redis job data is limited to
// the sync-job id: no tenant ids, payloads, rate amounts, guest data or credentials.

/** Delivers due sync jobs to workers. */
export const OTA_SYNC_QUEUE = 'ota-outbound-sync';
/** Carries the relay and reaper ticks (BullMQ job schedulers). */
export const OTA_SYNC_MAINTENANCE_QUEUE = 'ota-sync-maintenance';

/** Default Redis key prefix for MINT queues; tests inject a unique prefix. */
export const DEFAULT_QUEUE_PREFIX = 'mint';

/** Nest injection tokens. */
export const QUEUE_PREFIX = 'MINT_QUEUE_PREFIX';
export const QUEUE_CONNECTION_OPTIONS = 'MINT_QUEUE_CONNECTION_OPTIONS';

/** The only data a BullMQ delivery may carry. */
export interface OtaSyncQueueJobData {
  syncJobId: string;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Largest attempt number a delivery id may carry (attempt limits are 1..10). */
const MAX_DELIVERY_ATTEMPT = 10;

export function isSyncJobId(value: unknown): value is string {
  return typeof value === 'string' && UUID_PATTERN.test(value);
}

export function buildOtaSyncJobData(syncJobId: string): OtaSyncQueueJobData {
  if (!isSyncJobId(syncJobId)) throw new Error('syncJobId must be a UUID');
  return { syncJobId: syncJobId.toLowerCase() };
}

/**
 * Reads only `syncJobId` from delivered job data. Anything else a tampered or
 * legacy message carries (tenant ids, payloads) is ignored; invalid data yields null.
 */
export function parseOtaSyncJobData(data: unknown): OtaSyncQueueJobData | null {
  if (data === null || typeof data !== 'object' || Array.isArray(data)) return null;
  const syncJobId = (data as Record<string, unknown>).syncJobId;
  return isSyncJobId(syncJobId) ? { syncJobId: syncJobId.toLowerCase() } : null;
}

/**
 * BullMQ job id for delivering one attempt of a sync job: `sync-<uuid>-a<attempt>`.
 *
 * BullMQ 5.81.6 (`Job.validateOptions`) rejects custom ids that parse as integers and
 * ids containing `:` unless they split into exactly three parts (a legacy repeatable-
 * job exception), so `:` is deliberately not used. One id per attempt means the relay
 * can safely re-add the same attempt: BullMQ ignores an add whose id already exists.
 */
export function otaSyncDeliveryJobId(syncJobId: string, attempt: number): string {
  if (!isSyncJobId(syncJobId)) throw new Error('syncJobId must be a UUID');
  if (!Number.isInteger(attempt) || attempt < 1 || attempt > MAX_DELIVERY_ATTEMPT) {
    throw new Error(`attempt must be an integer between 1 and ${MAX_DELIVERY_ATTEMPT}`);
  }
  return `sync-${syncJobId.toLowerCase()}-a${attempt}`;
}
