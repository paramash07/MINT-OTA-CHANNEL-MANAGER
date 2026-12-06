import { MAX_TIMEOUT_MS } from '../adapters/core/http-transport';

// Timing for OTA sync workers (Phase 8F), checked against the Phase 8E transport and
// retry design:
//
// - One provider request may take at most MAX_TIMEOUT_MS (60 s); the default is 15 s.
// - An attempt (possibly several requests) is aborted after ATTEMPT_DEADLINE_MS.
// - A claimed job's lease lasts LEASE_MS, comfortably longer than the attempt
//   deadline plus the database completion, so a live worker never loses its lease.
// - The relay runs every RELAY_INTERVAL_MS, matching the smallest retry delay (5 s).
// - The reaper runs every REAPER_INTERVAL_MS, so a crashed attempt is recovered
//   within about LEASE_MS + REAPER_INTERVAL_MS.

export const ATTEMPT_DEADLINE_MS = 2 * 60_000;
export const LEASE_MS = 5 * 60_000;
export const RELAY_INTERVAL_MS = 5_000;
export const REAPER_INTERVAL_MS = 60_000;
/** Bounds accepted by the recorder for a lease duration. */
export const MIN_LEASE_MS = 1_000;
export const MAX_LEASE_MS = 60 * 60_000;

// Invariants the values above must keep (checked by sync-timing.spec.ts).
export const TIMING_INVARIANTS = Object.freeze({
  attemptAllowsTwoMaxRequests: ATTEMPT_DEADLINE_MS >= 2 * MAX_TIMEOUT_MS,
  leaseOutlastsAttempt: LEASE_MS >= ATTEMPT_DEADLINE_MS + 60_000,
  leaseWithinBounds: LEASE_MS >= MIN_LEASE_MS && LEASE_MS <= MAX_LEASE_MS,
});
