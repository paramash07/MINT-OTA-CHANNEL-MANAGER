import { createHash } from 'crypto';
import { AvailabilityUpdate, PushResult, RateUpdate } from './adapters/core/normalized-types';

// Pure helpers for sync idempotency and redacted payload summaries (Phase 8E).

/** JSON with recursively sorted object keys, so equal payloads hash equally. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(normalize(value));
}

function normalize(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(normalize);
  if (typeof value === 'object') {
    // Prisma.Decimal and similar value objects serialize through toJSON/toString.
    const asJson = (value as { toJSON?: () => unknown }).toJSON;
    if (typeof asJson === 'function' && Object.getPrototypeOf(value) !== Object.prototype) {
      return normalize(asJson.call(value));
    }
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v !== undefined) out[key] = normalize(v);
    }
    return out;
  }
  if (typeof value === 'number' && !Number.isFinite(value)) return null;
  return value;
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

/** 64 hex chars; fits `ota_sync_jobs.payloadHash` (VARCHAR(64)). */
export function payloadHash(payload: unknown): string {
  return sha256Hex(canonicalJson(payload));
}

export interface IdempotencyKeyInput {
  tenantId: string;
  accountId: string;
  direction: 'OUTBOUND' | 'INBOUND';
  entityType: string;
  /** What the payload covers, e.g. a date range; distinguishes jobs with equal payloads. */
  scopeKey: string;
  payloadHash: string;
}

/**
 * Content key: identifies *what* a job would send. `ota:v2:` + 64 hex chars (71 total).
 *
 * Equal content is only a duplicate while a job for it is still active (QUEUED or
 * RUNNING). Once that job is terminal, the same content may legitimately be sent
 * again (e.g. a rate changed 4500 → 5000 → 4500, or a failure was fixed), so each
 * job row stores `contentKey:g<generation>` (see `jobIdempotencyKey`).
 */
export function buildIdempotencyKey(input: IdempotencyKeyInput): string {
  return `ota:v2:${sha256Hex(
    canonicalJson([input.tenantId, input.accountId, input.direction, input.entityType, input.scopeKey, input.payloadHash]),
  )}`;
}

/** Largest generation accepted; keeps `ota_sync_jobs.idempotencyKey` within VARCHAR(128). */
export const MAX_IDEMPOTENCY_GENERATION = 999_999_999;

/** Stored per-job key: `<contentKey>:g<generation>` (at most 82 characters). */
export function jobIdempotencyKey(contentKey: string, generation: number): string {
  if (!Number.isSafeInteger(generation) || generation < 0 || generation > MAX_IDEMPOTENCY_GENERATION) {
    throw new RangeError('Invalid idempotency generation');
  }
  return `${contentKey}:g${generation}`;
}

/** Generation of a stored key for this content key, or `null` if it does not belong to it. */
export function idempotencyGeneration(storedKey: string, contentKey: string): number | null {
  const prefix = `${contentKey}:g`;
  if (!storedKey.startsWith(prefix)) return null;
  const rest = storedKey.slice(prefix.length);
  return /^(0|[1-9]\d{0,8})$/.test(rest) ? Number(rest) : null;
}

// ---------------------------------------------------------------------------
// Redacted summaries
// ---------------------------------------------------------------------------

export const SUMMARY_MAX_IDS = 50;

export type SyncSummaryKind = 'AVAILABILITY' | 'RATE' | 'CONNECTION' | 'RESERVATION' | 'CATALOG';

/**
 * The only shape persisted in `ota_sync_history.payloadSummaryJson`. It carries counts,
 * dates and external identifiers, and deliberately no rate amounts, credentials,
 * guest data or raw provider payloads.
 */
export interface SyncPayloadSummary {
  kind: SyncSummaryKind;
  itemCount: number;
  dateFrom?: string;
  dateTo?: string;
  externalRoomIds?: string[];
  externalRatePlanIds?: string[];
  currencies?: string[];
  accepted?: number;
  rejected?: number;
  skipped?: number;
  /** True when ID lists were capped at SUMMARY_MAX_IDS. */
  truncated?: boolean;
}

function capped(values: Iterable<string>): { list: string[]; truncated: boolean } {
  const unique = [...new Set(values)].sort();
  return { list: unique.slice(0, SUMMARY_MAX_IDS), truncated: unique.length > SUMMARY_MAX_IDS };
}

function dateBounds(dates: string[]): { dateFrom?: string; dateTo?: string } {
  if (dates.length === 0) return {};
  const sorted = [...dates].sort();
  return { dateFrom: sorted[0], dateTo: sorted[sorted.length - 1] };
}

export function summarizeAvailability(updates: readonly AvailabilityUpdate[], skipped = 0): SyncPayloadSummary {
  const rooms = capped(updates.map((u) => u.externalRoomId));
  return {
    kind: 'AVAILABILITY',
    itemCount: updates.length,
    ...dateBounds(updates.map((u) => u.date)),
    externalRoomIds: rooms.list,
    skipped,
    truncated: rooms.truncated,
  };
}

export function summarizeRates(updates: readonly RateUpdate[], skipped = 0): SyncPayloadSummary {
  const rooms = capped(updates.map((u) => u.externalRoomId));
  const plans = capped(updates.map((u) => u.externalRatePlanId));
  return {
    kind: 'RATE',
    itemCount: updates.length,
    ...dateBounds(updates.map((u) => u.date)),
    externalRoomIds: rooms.list,
    externalRatePlanIds: plans.list,
    currencies: [...new Set(updates.map((u) => u.currency))].sort(),
    skipped,
    truncated: rooms.truncated || plans.truncated,
  };
}

export function withPushOutcome(summary: SyncPayloadSummary, result: PushResult): SyncPayloadSummary {
  const rejected = result.items.filter((i) => i.outcome === 'REJECTED').length;
  return { ...summary, accepted: result.items.length - rejected, rejected };
}

const SUMMARY_KINDS = new Set<SyncSummaryKind>(['AVAILABILITY', 'RATE', 'CONNECTION', 'RESERVATION', 'CATALOG']);
const ID_PATTERN_MAX = 150;

/**
 * Defence in depth: rebuilds a summary from whitelisted fields only, so an
 * unexpected property can never reach the database.
 */
export function sanitizeSummary(summary: SyncPayloadSummary | null | undefined): SyncPayloadSummary | null {
  if (!summary || !SUMMARY_KINDS.has(summary.kind)) return null;
  const count = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : undefined);
  const date = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined);
  const ids = (v: unknown) =>
    Array.isArray(v)
      ? v.filter((x): x is string => typeof x === 'string' && x.length <= ID_PATTERN_MAX).slice(0, SUMMARY_MAX_IDS)
      : undefined;
  const currencies = Array.isArray(summary.currencies)
    ? summary.currencies.filter((c) => typeof c === 'string' && /^[A-Z]{3}$/.test(c)).slice(0, 10)
    : undefined;

  const out: SyncPayloadSummary = { kind: summary.kind, itemCount: count(summary.itemCount) ?? 0 };
  const optional: Partial<SyncPayloadSummary> = {
    dateFrom: date(summary.dateFrom),
    dateTo: date(summary.dateTo),
    externalRoomIds: ids(summary.externalRoomIds),
    externalRatePlanIds: ids(summary.externalRatePlanIds),
    currencies,
    accepted: count(summary.accepted),
    rejected: count(summary.rejected),
    skipped: count(summary.skipped),
    truncated: typeof summary.truncated === 'boolean' ? summary.truncated : undefined,
  };
  for (const [k, v] of Object.entries(optional)) {
    if (v !== undefined) (out as unknown as Record<string, unknown>)[k] = v;
  }
  return out;
}
