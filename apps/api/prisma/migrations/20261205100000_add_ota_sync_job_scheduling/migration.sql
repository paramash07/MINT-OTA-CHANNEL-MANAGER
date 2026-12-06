-- Phase 8F: OTA outbound sync scheduling (additive).
-- 1. rangeStart/rangeEnd: the property-local date range a job covers, so a worker can
--    rebuild the payload from current MINT data using only the stored row.
-- 2. leaseOwner/leaseExpiresAt: crash recovery for RUNNING jobs (a lease may only
--    exist on a RUNNING job; attemptCount remains the fencing token).
-- 3. Indexes for the relay (due QUEUED jobs) and the reaper (expired RUNNING leases),
--    which scan across tenants.
-- All new columns are nullable; existing rows keep NULLs and are otherwise unchanged.
-- No columns, rows, constraints or indexes are removed or renamed.

-- Refuse to continue if existing rows already violate the attempt bounds.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM "ota_sync_jobs"
    WHERE "maxAttempts" < 1
       OR "maxAttempts" > 10
       OR "attemptCount" < 0
       OR "attemptCount" > "maxAttempts"
  ) THEN
    RAISE EXCEPTION 'ota_sync_jobs contains rows with attempt counts outside 0..maxAttempts or maxAttempts outside 1..10; resolve them before applying this migration';
  END IF;
END $$;

ALTER TABLE "ota_sync_jobs"
  ADD COLUMN "rangeStart" DATE,
  ADD COLUMN "rangeEnd" DATE,
  ADD COLUMN "leaseExpiresAt" TIMESTAMPTZ(6),
  ADD COLUMN "leaseOwner" VARCHAR(100);

ALTER TABLE "ota_sync_jobs"
  -- Both dates or neither; inclusive range of at most 366 days (MAX_RESOLVE_DAYS).
  ADD CONSTRAINT "chk_ota_sync_job_range"
    CHECK (
      ("rangeStart" IS NULL AND "rangeEnd" IS NULL)
      OR (
        "rangeStart" IS NOT NULL
        AND "rangeEnd" IS NOT NULL
        AND "rangeEnd" >= "rangeStart"
        AND "rangeEnd" - "rangeStart" <= 365
      )
    ),
  -- Matches OtaSyncRecorderService (1..10) and the retry policy (never above maxAttempts).
  ADD CONSTRAINT "chk_ota_sync_job_attempts"
    CHECK (
      "maxAttempts" BETWEEN 1 AND 10
      AND "attemptCount" >= 0
      AND "attemptCount" <= "maxAttempts"
    ),
  -- Owner and expiry together, non-blank owner, and only while RUNNING.
  ADD CONSTRAINT "chk_ota_sync_job_lease"
    CHECK (
      ("leaseOwner" IS NULL AND "leaseExpiresAt" IS NULL)
      OR (
        "leaseOwner" IS NOT NULL
        AND "leaseExpiresAt" IS NOT NULL
        AND length(btrim("leaseOwner")) > 0
        AND "status" = 'RUNNING'
      )
    );

-- Names match Prisma's defaults for @@index([status, nextAttemptAt]) and
-- @@index([status, leaseExpiresAt]), so schema.prisma and the database agree.
CREATE INDEX "ota_sync_jobs_status_nextAttemptAt_idx" ON "ota_sync_jobs"("status", "nextAttemptAt");
CREATE INDEX "ota_sync_jobs_status_leaseExpiresAt_idx" ON "ota_sync_jobs"("status", "leaseExpiresAt");
