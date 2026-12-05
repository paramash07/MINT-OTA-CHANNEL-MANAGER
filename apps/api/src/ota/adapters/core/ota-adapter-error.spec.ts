import {
  ERROR_CODE_MAX_LENGTH,
  ERROR_MESSAGE_MAX_LENGTH,
  OtaAdapterError,
  OtaAdapterErrorCategory,
  RETRYABLE_CATEGORIES,
  runAdapterCall,
  sanitizeErrorCode,
  sanitizeErrorMessage,
  toOtaAdapterError,
} from './ota-adapter-error';
import { decideRetry, DEFAULT_BACKOFF_MS, MAX_RETRY_AFTER_MS } from './retry-policy';

describe('OtaAdapterError classification', () => {
  it.each(Object.entries(RETRYABLE_CATEGORIES))('%s retryable=%s', (category, retryable) => {
    expect(new OtaAdapterError(category as OtaAdapterErrorCategory, 'x').retryable).toBe(retryable);
  });

  it('treats auth, validation, mapping, unsupported and not-configured as permanent', () => {
    for (const c of ['AUTH', 'PERMISSION', 'VALIDATION', 'MAPPING', 'UNSUPPORTED', 'NOT_CONFIGURED'] as const) {
      expect(RETRYABLE_CATEGORIES[c]).toBe(false);
    }
  });

  it('sanitizes codes to a bounded uppercase token', () => {
    expect(sanitizeErrorCode('bad code / <x>')).toBe('BAD_CODE_X');
    expect(sanitizeErrorCode('')).toBe('UNKNOWN');
    expect(sanitizeErrorCode('a'.repeat(500))).toHaveLength(ERROR_CODE_MAX_LENGTH);
    expect(new OtaAdapterError('TRANSIENT', 'x').code).toBe('TRANSIENT');
  });

  it('redacts e-mails, long numbers and control characters and caps message length', () => {
    const msg = sanitizeErrorMessage('Guest jane.doe@example.com phone +91 98765 43210\u0000\nend');
    expect(msg).not.toContain('jane.doe@example.com');
    expect(msg).not.toContain('98765');
    expect(msg).toContain('[redacted-email]');
    expect([...msg].some((ch) => ch.charCodeAt(0) < 0x20)).toBe(false);
    expect(sanitizeErrorMessage('x'.repeat(5000))).toHaveLength(ERROR_MESSAGE_MAX_LENGTH);
  });

  it('ignores invalid retry-after values', () => {
    expect(new OtaAdapterError('RATE_LIMITED', 'x', { retryAfterMs: -1 }).retryAfterMs).toBeUndefined();
    expect(new OtaAdapterError('RATE_LIMITED', 'x', { retryAfterMs: Number.NaN }).retryAfterMs).toBeUndefined();
  });

  it('wraps unexpected errors without propagating their message', () => {
    const wrapped = toOtaAdapterError(new Error('<xml>secret=abc</xml>'));
    expect(wrapped.category).toBe('UNKNOWN');
    expect(wrapped.message).not.toContain('secret');
    const abort = new Error('aborted');
    abort.name = 'AbortError';
    expect(toOtaAdapterError(abort).category).toBe('TIMEOUT');
    const original = new OtaAdapterError('MAPPING', 'm');
    expect(toOtaAdapterError(original)).toBe(original);
  });

  it('runAdapterCall never throws', async () => {
    await expect(runAdapterCall(async () => 1)).resolves.toEqual({ ok: true, value: 1 });
    const failed = await runAdapterCall(async () => {
      throw new Error('boom');
    });
    expect(failed.ok).toBe(false);
  });
});

describe('decideRetry', () => {
  const transient = new OtaAdapterError('TRANSIENT', 'x');

  it('follows the documented backoff schedule', () => {
    expect(DEFAULT_BACKOFF_MS).toEqual([5_000, 30_000, 120_000, 600_000, 1_800_000]);
    expect(decideRetry(transient, 1)).toEqual({ action: 'RETRY', delayMs: 5_000 });
    expect(decideRetry(transient, 2)).toEqual({ action: 'RETRY', delayMs: 30_000 });
    expect(decideRetry(transient, 4)).toEqual({ action: 'RETRY', delayMs: 600_000 });
  });

  it('dead-letters retryable failures once attempts are exhausted', () => {
    expect(decideRetry(transient, 5)).toEqual({ action: 'DEAD_LETTER' });
    expect(decideRetry(transient, 2, { maxAttempts: 2 })).toEqual({ action: 'DEAD_LETTER' });
  });

  it('fails permanent errors immediately without retrying', () => {
    expect(decideRetry(new OtaAdapterError('AUTH', 'x'), 1)).toEqual({ action: 'FAIL' });
    expect(decideRetry(new OtaAdapterError('VALIDATION', 'x'), 1)).toEqual({ action: 'FAIL' });
  });

  it('honours a larger provider retry-after, capped at one hour', () => {
    expect(decideRetry(new OtaAdapterError('RATE_LIMITED', 'x', { retryAfterMs: 90_000 }), 1)).toEqual({
      action: 'RETRY',
      delayMs: 90_000,
    });
    expect(decideRetry(new OtaAdapterError('RATE_LIMITED', 'x', { retryAfterMs: 1_000 }), 2)).toEqual({
      action: 'RETRY',
      delayMs: 30_000,
    });
    expect(
      decideRetry(new OtaAdapterError('RATE_LIMITED', 'x', { retryAfterMs: 99 * MAX_RETRY_AFTER_MS }), 1),
    ).toEqual({ action: 'RETRY', delayMs: MAX_RETRY_AFTER_MS });
  });
});
