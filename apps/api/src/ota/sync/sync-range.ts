import { MAX_RESOLVE_DAYS } from '../ota-mapping-resolver.service';

// Date ranges for OTA sync jobs (Phase 8F). Dates are property-local calendar dates
// (`YYYY-MM-DD`), stored as PostgreSQL DATE and handled as UTC midnight in code.

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;

export type SyncRangeError = 'INVALID_DATE' | 'END_BEFORE_START' | 'RANGE_TOO_LONG';

export interface SyncRange {
  from: string;
  to: string;
}

export type SyncRangeResult =
  | { ok: true; from: string; to: string; fromDate: Date; toDate: Date; days: number }
  | { ok: false; error: SyncRangeError };

/** A real calendar date in `YYYY-MM-DD` form, as UTC midnight; otherwise null. */
export function parseLocalDate(value: unknown): Date | null {
  if (typeof value !== 'string' || !DATE_PATTERN.test(value)) return null;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) return null;
  return parsed;
}

export function toLocalDateString(value: Date): string {
  return value.toISOString().slice(0, 10);
}

/** Validates an inclusive range of at most MAX_RESOLVE_DAYS (366) days. */
export function validateSyncRange(range: { from: unknown; to: unknown }): SyncRangeResult {
  const fromDate = parseLocalDate(range.from);
  const toDate = parseLocalDate(range.to);
  if (!fromDate || !toDate) return { ok: false, error: 'INVALID_DATE' };
  const days = (toDate.getTime() - fromDate.getTime()) / DAY_MS + 1;
  if (days < 1) return { ok: false, error: 'END_BEFORE_START' };
  if (days > MAX_RESOLVE_DAYS) return { ok: false, error: 'RANGE_TOO_LONG' };
  return { ok: true, from: range.from as string, to: range.to as string, fromDate, toDate, days };
}

/**
 * Splits a valid range into whole calendar months. Requests touching the same month
 * map to the same job range, so they coalesce while that job is still QUEUED. Each
 * job rebuilds the full month from current MINT data when it runs.
 */
export function monthBuckets(range: SyncRange): SyncRange[] {
  const result = validateSyncRange(range);
  if (!result.ok) throw new RangeError(`Invalid sync range: ${result.error}`);
  const buckets: SyncRange[] = [];
  let year = result.fromDate.getUTCFullYear();
  let month = result.fromDate.getUTCMonth();
  const endKey = result.toDate.getUTCFullYear() * 12 + result.toDate.getUTCMonth();
  while (year * 12 + month <= endKey) {
    const first = new Date(Date.UTC(year, month, 1));
    const last = new Date(Date.UTC(year, month + 1, 0));
    buckets.push({ from: toLocalDateString(first), to: toLocalDateString(last) });
    month += 1;
    if (month === 12) {
      month = 0;
      year += 1;
    }
  }
  return buckets;
}
