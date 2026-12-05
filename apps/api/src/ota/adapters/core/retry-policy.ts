import { OtaAdapterError } from './ota-adapter-error';

/**
 * Backoff schedule from docs/OTA_INTEGRATION_ARCHITECTURE.md §5:
 * delay before attempt 2, 3, 4, 5 and 6 (5s, 30s, 2m, 10m, 30m).
 */
export const DEFAULT_BACKOFF_MS: readonly number[] = [5_000, 30_000, 120_000, 600_000, 1_800_000];
export const DEFAULT_MAX_ATTEMPTS = 5;
/** Upper bound for a provider-requested Retry-After. */
export const MAX_RETRY_AFTER_MS = 3_600_000;

export type RetryDecision =
  | { action: 'RETRY'; delayMs: number }
  /** Permanent failure: retrying cannot help. */
  | { action: 'FAIL' }
  /** Retryable failure, but the attempt budget is exhausted. */
  | { action: 'DEAD_LETTER' };

export interface RetryPolicyOptions {
  maxAttempts?: number;
  backoffMs?: readonly number[];
}

/**
 * Decides what happens after a failed attempt.
 * @param attemptNumber 1-based number of the attempt that just failed.
 */
export function decideRetry(
  error: OtaAdapterError,
  attemptNumber: number,
  options: RetryPolicyOptions = {},
): RetryDecision {
  const maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const backoff = options.backoffMs ?? DEFAULT_BACKOFF_MS;

  if (!error.retryable) return { action: 'FAIL' };
  if (attemptNumber >= maxAttempts) return { action: 'DEAD_LETTER' };

  const scheduled = backoff[Math.min(Math.max(attemptNumber, 1), backoff.length) - 1] ?? 0;
  const requested =
    error.retryAfterMs !== undefined ? Math.min(error.retryAfterMs, MAX_RETRY_AFTER_MS) : 0;
  return { action: 'RETRY', delayMs: Math.max(scheduled, requested) };
}
