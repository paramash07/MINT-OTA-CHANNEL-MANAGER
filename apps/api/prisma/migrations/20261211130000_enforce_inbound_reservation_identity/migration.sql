-- Preserve the applied Stage 1 migration and add resolved-binding identity,
-- plus the structural eligibility boundary for the future inbound worker.
BEGIN;

CREATE UNIQUE INDEX "ota_providers_binding_identity_key" ON "ota_providers" ("id", "code");
CREATE UNIQUE INDEX "ota_accounts_binding_identity_key"
  ON "ota_channel_accounts" ("tenantId", "propertyId", "id", "providerId");
CREATE UNIQUE INDEX "reservations_binding_identity_key"
  ON "reservations" ("tenantId", "propertyId", "id", "source", "externalReservationId");

ALTER TABLE "ota_reservation_bindings"
  ADD COLUMN "boundProviderId" UUID,
  ADD COLUMN "boundProviderCode" "OtaProviderCode",
  ADD COLUMN "boundReservationSource" "ReservationSource";

CREATE FUNCTION "maintain_ota_reservation_binding_identity"() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD."reservationId" IS NOT NULL AND
       ROW(OLD."tenantId", OLD."propertyId", OLD."accountId", OLD."externalReservationId", OLD."reservationId")
       IS DISTINCT FROM
       ROW(NEW."tenantId", NEW."propertyId", NEW."accountId", NEW."externalReservationId", NEW."reservationId") THEN
      RAISE EXCEPTION 'Resolved OTA reservation binding identity is immutable'
        USING ERRCODE = '23514', CONSTRAINT = 'chk_ota_reservation_binding_immutable_identity';
    END IF;
  END IF;

  IF NEW."reservationId" IS NULL THEN
    NEW."boundProviderId" := NULL;
    NEW."boundProviderCode" := NULL;
    NEW."boundReservationSource" := NULL;
    RETURN NEW;
  END IF;

  -- Read through the account scope. The foreign keys below recheck these
  -- values against concurrent account, provider, and reservation updates.
  EXECUTE format(
    'SELECT a."providerId", p."code" FROM %I.ota_channel_accounts a
       JOIN %I.ota_providers p ON p."id" = a."providerId"
       WHERE a."tenantId" = $1 AND a."propertyId" = $2 AND a."id" = $3',
    TG_TABLE_SCHEMA, TG_TABLE_SCHEMA)
    INTO NEW."boundProviderId", NEW."boundProviderCode"
    USING NEW."tenantId", NEW."propertyId", NEW."accountId";
  NEW."boundReservationSource" := NEW."boundProviderCode"::text;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "maintain_ota_reservation_binding_identity" BEFORE INSERT OR UPDATE ON "ota_reservation_bindings"
  FOR EACH ROW EXECUTE FUNCTION "maintain_ota_reservation_binding_identity"();

-- Existing unresolved rows stay untouched. A previously resolved row must
-- already be valid under the new constraints or the migration rolls back.
UPDATE "ota_reservation_bindings" SET "boundProviderId" = NULL WHERE "reservationId" IS NOT NULL;

ALTER TABLE "ota_reservation_bindings"
  DROP CONSTRAINT "ota_reservation_bindings_account_scope_fkey",
  ADD CONSTRAINT "ota_reservation_bindings_account_scope_fkey"
    FOREIGN KEY ("tenantId", "propertyId", "accountId")
    REFERENCES "ota_channel_accounts" ("tenantId", "propertyId", "id") ON DELETE NO ACTION ON UPDATE RESTRICT,
  ADD CONSTRAINT "ota_bindings_account_provider_fkey"
    FOREIGN KEY ("tenantId", "propertyId", "accountId", "boundProviderId")
    REFERENCES "ota_channel_accounts" ("tenantId", "propertyId", "id", "providerId") ON DELETE NO ACTION ON UPDATE RESTRICT,
  ADD CONSTRAINT "ota_bindings_provider_code_fkey"
    FOREIGN KEY ("boundProviderId", "boundProviderCode")
    REFERENCES "ota_providers" ("id", "code") ON DELETE NO ACTION ON UPDATE RESTRICT,
  ADD CONSTRAINT "ota_bindings_reservation_identity_fkey"
    FOREIGN KEY ("tenantId", "propertyId", "reservationId", "boundReservationSource", "externalReservationId")
    REFERENCES "reservations" ("tenantId", "propertyId", "id", "source", "externalReservationId")
    ON DELETE NO ACTION ON UPDATE RESTRICT,
  ADD CONSTRAINT "chk_ota_reservation_binding_provider_identity" CHECK (
    ("reservationId" IS NULL AND "boundProviderId" IS NULL AND "boundProviderCode" IS NULL AND "boundReservationSource" IS NULL)
    OR (
      "reservationId" IS NOT NULL AND "boundProviderId" IS NOT NULL AND "boundProviderCode" IS NOT NULL
      AND "boundReservationSource" IS NOT NULL AND "boundReservationSource"::text = "boundProviderCode"::text
    )
  );

CREATE INDEX "ota_bindings_provider_code_idx"
  ON "ota_reservation_bindings" ("boundProviderId", "boundProviderCode");

CREATE FUNCTION "prevent_ota_inbound_job_reassociation"() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF OLD."inboundReceiptId" IS NOT NULL AND
     ROW(OLD."tenantId", OLD."propertyId", OLD."accountId", OLD."inboundReceiptId")
     IS DISTINCT FROM ROW(NEW."tenantId", NEW."propertyId", NEW."accountId", NEW."inboundReceiptId") THEN
    RAISE EXCEPTION 'Associated inbound job receipt identity is immutable'
      USING ERRCODE = '23514', CONSTRAINT = 'chk_ota_inbound_job_receipt_immutable';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "prevent_ota_inbound_job_reassociation"
  BEFORE UPDATE OF "tenantId", "propertyId", "accountId", "inboundReceiptId" ON "ota_sync_jobs"
  FOR EACH ROW WHEN (OLD."inboundReceiptId" IS NOT NULL)
  EXECUTE FUNCTION "prevent_ota_inbound_job_reassociation"();

CREATE VIEW "ota_associated_inbound_reservation_jobs" AS
  SELECT j.*
  FROM "ota_sync_jobs" j
  WHERE j."direction" = 'INBOUND' AND j."entityType" = 'RESERVATION' AND j."inboundReceiptId" IS NOT NULL;

COMMENT ON VIEW "ota_associated_inbound_reservation_jobs" IS
  'Structural candidate set for inbound discovery, claim, recovery, and fenced application. Join the receipt on the full scope and typed ID. Legacy entityId is insufficient. Authenticate and validate the supported snapshot before any domain write.';

COMMIT;
