import { readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';
import { MAX_TIMEOUT_MS } from '../adapters/core/http-transport';
import { ATTEMPT_DEADLINE_MS, LEASE_MS, RELAY_INTERVAL_MS, TIMING_INVARIANTS } from './sync-timing';

describe('OTA sync timing', () => {
  it('keeps every timing invariant', () => {
    expect(TIMING_INVARIANTS).toEqual({
      attemptAllowsTwoMaxRequests: true,
      leaseOutlastsAttempt: true,
      leaseWithinBounds: true,
    });
    expect(ATTEMPT_DEADLINE_MS).toBeGreaterThanOrEqual(2 * MAX_TIMEOUT_MS);
    expect(LEASE_MS).toBeGreaterThan(ATTEMPT_DEADLINE_MS);
    // The relay must poll at least as often as the shortest retry delay (5 s).
    expect(RELAY_INTERVAL_MS).toBeLessThanOrEqual(5_000);
  });
});

describe('Phase 8E startAttempt primitive', () => {
  function sources(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) return sources(path);
      return name.endsWith('.ts') && !name.endsWith('.spec.ts') ? [path] : [];
    });
  }

  it('is not called by production code (workers must use claimJob)', () => {
    const root = join(__dirname, '..', '..');
    const callers = sources(root).filter((file) => readFileSync(file, 'utf8').includes('.startAttempt('));
    expect(callers).toEqual([]);
  });
});
