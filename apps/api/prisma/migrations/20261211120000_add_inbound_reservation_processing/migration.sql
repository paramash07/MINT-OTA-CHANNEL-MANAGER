-- Phase 8G.4.2 Stage 1. Old jobs and receipts are left unassociated.
BEGIN;

-- Existing rows share an initial baseline. Subsequent inserts and relevant changes
-- get fresh values, including inserts that reuse a previously deleted row's ID.
CREATE SEQUENCE "ota_inbound_revision_seq" AS BIGINT START WITH 2 CACHE 1 NO CYCLE;
REVOKE ALL ON SEQUENCE "ota_inbound_revision_seq" FROM PUBLIC;

CREATE FUNCTION "maintain_ota_inbound_revision"() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  old_row jsonb;
  new_row jsonb;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    old_row := to_jsonb(OLD);
    new_row := to_jsonb(NEW);
    IF NOT EXISTS (
      SELECT 1 FROM unnest(TG_ARGV) AS watched(column_name)
      WHERE old_row -> watched.column_name IS DISTINCT FROM new_row -> watched.column_name
    ) THEN
      NEW."inboundRevision" := OLD."inboundRevision";
      RETURN NEW;
    END IF;
  END IF;

  NEW."inboundRevision" := nextval(format('%I.%I', TG_TABLE_SCHEMA, 'ota_inbound_revision_seq')::regclass);
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION "maintain_ota_inbound_revision"() FROM PUBLIC;

ALTER TABLE "tenants" ADD COLUMN "inboundRevision" BIGINT NOT NULL DEFAULT 1;
ALTER TABLE "properties" ADD COLUMN "inboundRevision" BIGINT NOT NULL DEFAULT 1;
ALTER TABLE "room_types" ADD COLUMN "inboundRevision" BIGINT NOT NULL DEFAULT 1;
ALTER TABLE "rate_plans" ADD COLUMN "inboundRevision" BIGINT NOT NULL DEFAULT 1;
ALTER TABLE "ota_providers" ADD COLUMN "inboundRevision" BIGINT NOT NULL DEFAULT 1;
ALTER TABLE "ota_channel_accounts" ADD COLUMN "inboundRevision" BIGINT NOT NULL DEFAULT 1;
ALTER TABLE "ota_property_mappings" ADD COLUMN "inboundRevision" BIGINT NOT NULL DEFAULT 1;
ALTER TABLE "ota_room_mappings" ADD COLUMN "inboundRevision" BIGINT NOT NULL DEFAULT 1;
ALTER TABLE "ota_rate_plan_mappings" ADD COLUMN "inboundRevision" BIGINT NOT NULL DEFAULT 1;

CREATE TRIGGER "maintain_ota_inbound_revision" BEFORE INSERT OR UPDATE ON "tenants"
  FOR EACH ROW EXECUTE FUNCTION "maintain_ota_inbound_revision"('id', 'status');
CREATE TRIGGER "maintain_ota_inbound_revision" BEFORE INSERT OR UPDATE ON "properties"
  FOR EACH ROW EXECUTE FUNCTION "maintain_ota_inbound_revision"('id', 'tenantId', 'isActive', 'currency', 'timezone');
CREATE TRIGGER "maintain_ota_inbound_revision" BEFORE INSERT OR UPDATE ON "room_types"
  FOR EACH ROW EXECUTE FUNCTION "maintain_ota_inbound_revision"(
    'id', 'tenantId', 'propertyId', 'isActive', 'totalPhysicalRooms',
    'baseOccupancy', 'maxOccupancy', 'maxAdults', 'maxChildren'
  );
CREATE TRIGGER "maintain_ota_inbound_revision" BEFORE INSERT OR UPDATE ON "rate_plans"
  FOR EACH ROW EXECUTE FUNCTION "maintain_ota_inbound_revision"(
    'id', 'tenantId', 'propertyId', 'roomTypeId', 'isActive', 'mealPlan', 'isRefundable'
  );
CREATE TRIGGER "maintain_ota_inbound_revision" BEFORE INSERT OR UPDATE ON "ota_providers"
  FOR EACH ROW EXECUTE FUNCTION "maintain_ota_inbound_revision"('id', 'code', 'isActive');
CREATE TRIGGER "maintain_ota_inbound_revision" BEFORE INSERT OR UPDATE ON "ota_channel_accounts"
  FOR EACH ROW EXECUTE FUNCTION "maintain_ota_inbound_revision"(
    'id', 'tenantId', 'propertyId', 'providerId', 'status', 'encryptedCredentials',
    'credentialNonce', 'credentialAuthTag', 'credentialKeyVersion', 'credentialsUpdatedAt', 'credentialsRevokedAt'
  );
CREATE TRIGGER "maintain_ota_inbound_revision" BEFORE INSERT OR UPDATE ON "ota_property_mappings"
  FOR EACH ROW EXECUTE FUNCTION "maintain_ota_inbound_revision"(
    'id', 'tenantId', 'propertyId', 'accountId', 'status', 'externalPropertyId'
  );
CREATE TRIGGER "maintain_ota_inbound_revision" BEFORE INSERT OR UPDATE ON "ota_room_mappings"
  FOR EACH ROW EXECUTE FUNCTION "maintain_ota_inbound_revision"(
    'id', 'tenantId', 'propertyId', 'accountId', 'status', 'externalRoomId', 'roomTypeId'
  );
CREATE TRIGGER "maintain_ota_inbound_revision" BEFORE INSERT OR UPDATE ON "ota_rate_plan_mappings"
  FOR EACH ROW EXECUTE FUNCTION "maintain_ota_inbound_revision"(
    'id', 'tenantId', 'propertyId', 'accountId', 'status', 'externalRatePlanId', 'roomTypeId', 'ratePlanId'
  );

-- The nullable account mirror allows the scoped FK to apply only to associated
-- inbound jobs, even if an old webhook receipt's account/property scope is invalid.
ALTER TABLE "ota_sync_jobs"
  ADD COLUMN "inboundReceiptId" UUID,
  ADD COLUMN "inboundAccountId" UUID,
  ADD CONSTRAINT "ota_sync_jobs_inbound_receipt_fkey"
    FOREIGN KEY ("tenantId", "propertyId", "accountId", "inboundReceiptId")
    REFERENCES "ota_webhook_events" ("tenantId", "propertyId", "accountId", "id")
    ON DELETE NO ACTION ON UPDATE RESTRICT,
  ADD CONSTRAINT "ota_sync_jobs_inbound_account_fkey"
    FOREIGN KEY ("tenantId", "propertyId", "inboundAccountId")
    REFERENCES "ota_channel_accounts" ("tenantId", "propertyId", "id")
    ON DELETE NO ACTION ON UPDATE RESTRICT,
  ADD CONSTRAINT "chk_ota_sync_job_inbound_receipt" CHECK (
    ("inboundReceiptId" IS NULL AND "inboundAccountId" IS NULL)
    OR (
      "inboundReceiptId" IS NOT NULL AND "inboundAccountId" IS NOT NULL AND "inboundAccountId" = "accountId"
      AND "direction" = 'INBOUND' AND "entityType" = 'RESERVATION'
      AND "entityId" IS NOT NULL AND "entityId" = "inboundReceiptId"::text
      AND ("status" <> 'RUNNING' OR ("leaseOwner" IS NOT NULL AND "leaseExpiresAt" IS NOT NULL))
    )
  );

CREATE UNIQUE INDEX "ota_sync_jobs_inbound_receipt_key"
  ON "ota_sync_jobs" ("tenantId", "propertyId", "accountId", "inboundReceiptId");

CREATE INDEX "ota_sync_jobs_inbound_due_idx"
  ON "ota_sync_jobs" ("nextAttemptAt" ASC NULLS FIRST, "createdAt", "id")
  WHERE "direction" = 'INBOUND' AND "entityType" = 'RESERVATION'
    AND "inboundReceiptId" IS NOT NULL AND "status" = 'QUEUED';
CREATE INDEX "ota_sync_jobs_inbound_expired_lease_idx"
  ON "ota_sync_jobs" ("leaseExpiresAt", "id")
  WHERE "direction" = 'INBOUND' AND "entityType" = 'RESERVATION'
    AND "inboundReceiptId" IS NOT NULL AND "status" = 'RUNNING';
CREATE UNIQUE INDEX "ota_sync_jobs_inbound_running_account_key"
  ON "ota_sync_jobs" ("tenantId", "accountId")
  WHERE "direction" = 'INBOUND' AND "entityType" = 'RESERVATION'
    AND "inboundReceiptId" IS NOT NULL AND "status" = 'RUNNING';

CREATE TABLE "ota_reservation_bindings" (
  "tenantId" UUID NOT NULL,
  "propertyId" UUID NOT NULL,
  "accountId" UUID NOT NULL,
  "externalReservationId" VARCHAR(150) NOT NULL,
  "reservationId" UUID,
  "requiresReview" BOOLEAN NOT NULL DEFAULT false,
  "lastAppliedReservationVersion" INTEGER,
  "lastOrderingScheme" VARCHAR(150),
  "lastOrderingSequence" BIGINT,
  "lastAppliedIntentHash" VARCHAR(64),
  CONSTRAINT "ota_reservation_bindings_pkey" PRIMARY KEY ("tenantId", "propertyId", "accountId", "externalReservationId"),
  CONSTRAINT "ota_reservation_bindings_account_scope_fkey"
    FOREIGN KEY ("tenantId", "propertyId", "accountId")
    REFERENCES "ota_channel_accounts" ("tenantId", "propertyId", "id") ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT "ota_reservation_bindings_reservation_scope_fkey"
    FOREIGN KEY ("tenantId", "propertyId", "reservationId")
    REFERENCES "reservations" ("tenantId", "propertyId", "id") ON DELETE NO ACTION ON UPDATE RESTRICT,
  CONSTRAINT "chk_ota_reservation_binding_identity" CHECK (length(btrim("externalReservationId")) > 0),
  CONSTRAINT "chk_ota_reservation_binding_applied" CHECK (
    ("reservationId" IS NULL AND "lastAppliedReservationVersion" IS NULL AND "lastAppliedIntentHash" IS NULL
      AND "lastOrderingScheme" IS NULL AND "lastOrderingSequence" IS NULL)
    OR (
      "reservationId" IS NOT NULL
      AND "lastAppliedReservationVersion" IS NOT NULL AND "lastAppliedReservationVersion" > 0
      AND "lastAppliedIntentHash" IS NOT NULL AND "lastAppliedIntentHash" ~ '^[0-9a-f]{64}$'
    )
  ),
  CONSTRAINT "chk_ota_reservation_binding_ordering" CHECK (
    ("lastOrderingScheme" IS NULL AND "lastOrderingSequence" IS NULL)
    OR (
      "lastOrderingScheme" IS NOT NULL AND length(btrim("lastOrderingScheme")) > 0
      AND "lastOrderingSequence" IS NOT NULL AND "lastOrderingSequence" > 0
    )
  )
);

CREATE UNIQUE INDEX "ota_reservation_bindings_reservation_key"
  ON "ota_reservation_bindings" ("tenantId", "propertyId", "reservationId");

COMMIT;
