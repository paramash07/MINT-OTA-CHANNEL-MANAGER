// Provider-independent error classification for OTA adapters (Phase 8E).

export type OtaAdapterErrorCategory =
  | 'AUTH'
  | 'PERMISSION'
  | 'VALIDATION'
  | 'MAPPING'
  | 'RATE_LIMITED'
  | 'TRANSIENT'
  | 'UNAVAILABLE'
  | 'TIMEOUT'
  | 'UNSUPPORTED'
  | 'NOT_CONFIGURED'
  | 'UNKNOWN';

/** Whether a failure in each category may succeed if simply retried later. */
export const RETRYABLE_CATEGORIES: Readonly<Record<OtaAdapterErrorCategory, boolean>> = {
  AUTH: false,
  PERMISSION: false,
  VALIDATION: false,
  MAPPING: false,
  RATE_LIMITED: true,
  TRANSIENT: true,
  UNAVAILABLE: true,
  TIMEOUT: true,
  UNSUPPORTED: false,
  NOT_CONFIGURED: false,
  // Unknown failures are retried, bounded by the job's maximum attempts.
  UNKNOWN: true,
};

/** Matches `ota_channel_accounts.lastErrorCode` / `ota_sync_*.lastErrorCode` (VARCHAR(100)). */
export const ERROR_CODE_MAX_LENGTH = 100;
/** Matches `ota_sync_history.errorMessage` (VARCHAR(1000)). */
export const ERROR_MESSAGE_MAX_LENGTH = 1000;

const EMAIL_PATTERN = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
// Long digit runs (phone numbers, card-like numbers) are redacted defensively.
const LONG_DIGITS_PATTERN = /\+?\d[\d\s-]{7,}\d/g;

function stripControlCharacters(value: string): string {
  let out = '';
  for (const ch of value) {
    const code = ch.charCodeAt(0);
    out += code <= 0x1f || (code >= 0x7f && code <= 0x9f) ? ' ' : ch;
  }
  return out;
}

/** Uppercase token of `[A-Z0-9_.:-]`, at most 100 characters. */
export function sanitizeErrorCode(code: string | undefined | null): string {
  const cleaned = (code ?? '')
    .toUpperCase()
    .replace(/[^A-Z0-9_.:-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, ERROR_CODE_MAX_LENGTH);
  return cleaned || 'UNKNOWN';
}

/**
 * Message safe to persist: control characters removed, e-mail addresses and long
 * digit runs redacted, length capped. Adapters must still never put credential
 * values or raw provider bodies into messages.
 */
export function sanitizeErrorMessage(message: string | undefined | null): string {
  return stripControlCharacters(message ?? '')
    .replace(EMAIL_PATTERN, '[redacted-email]')
    .replace(LONG_DIGITS_PATTERN, '[redacted-number]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, ERROR_MESSAGE_MAX_LENGTH);
}

export interface OtaAdapterErrorOptions {
  /** Provider- or framework-specific code, sanitized on construction. */
  code?: string;
  /** HTTP status of the provider response, when there was one. */
  httpStatus?: number;
  /** Provider-requested delay before retrying, in milliseconds. */
  retryAfterMs?: number;
}

export class OtaAdapterError extends Error {
  readonly category: OtaAdapterErrorCategory;
  readonly code: string;
  readonly httpStatus?: number;
  readonly retryAfterMs?: number;

  constructor(category: OtaAdapterErrorCategory, message: string, options: OtaAdapterErrorOptions = {}) {
    super(sanitizeErrorMessage(message));
    this.name = 'OtaAdapterError';
    this.category = category;
    this.code = sanitizeErrorCode(options.code ?? category);
    this.httpStatus = options.httpStatus;
    if (options.retryAfterMs !== undefined && Number.isFinite(options.retryAfterMs) && options.retryAfterMs >= 0) {
      this.retryAfterMs = options.retryAfterMs;
    }
  }

  get retryable(): boolean {
    return RETRYABLE_CATEGORIES[this.category];
  }
}

/**
 * Converts anything thrown by adapter code into an `OtaAdapterError`. Messages of
 * unexpected errors are not propagated, because they may contain provider bodies.
 */
export function toOtaAdapterError(error: unknown): OtaAdapterError {
  if (error instanceof OtaAdapterError) return error;
  if (error instanceof Error && error.name === 'AbortError') {
    return new OtaAdapterError('TIMEOUT', 'The adapter call was aborted or timed out', { code: 'ADAPTER_TIMEOUT' });
  }
  return new OtaAdapterError('UNKNOWN', 'Unexpected adapter failure', { code: 'ADAPTER_UNEXPECTED_ERROR' });
}

export type AdapterCallOutcome<T> = { ok: true; value: T } | { ok: false; error: OtaAdapterError };

/** Runs an adapter call and never throws: failures come back classified. */
export async function runAdapterCall<T>(call: () => Promise<T>): Promise<AdapterCallOutcome<T>> {
  try {
    return { ok: true, value: await call() };
  } catch (error) {
    return { ok: false, error: toOtaAdapterError(error) };
  }
}
