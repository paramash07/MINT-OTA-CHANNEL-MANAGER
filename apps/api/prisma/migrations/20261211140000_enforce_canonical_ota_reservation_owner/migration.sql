-- Persist the account that owns a canonical reservation. A provider match
-- alone cannot establish ownership for an unbound historical reservation.
BEGIN;

ALTER TABLE "reservations" ADD COLUMN "otaAccountId" UUID;

-- Carry forward the resolved bindings validated by the preceding migration.
-- All other historical reservations remain unassigned.
UPDATE "reservations" r SET "otaAccountId" = b."accountId"
FROM "ota_reservation_bindings" b
WHERE r."tenantId" = b."tenantId" AND r."propertyId" = b."propertyId" AND r."id" = b."reservationId";

ALTER TABLE "reservations" ADD CONSTRAINT "reservations_ota_account_scope_fkey"
  FOREIGN KEY ("tenantId", "propertyId", "otaAccountId")
  REFERENCES "ota_channel_accounts" ("tenantId", "propertyId", "id") ON DELETE NO ACTION ON UPDATE RESTRICT;

ALTER TABLE "reservations" ADD CONSTRAINT "chk_reservations_ota_owner_source" CHECK (
  "otaAccountId" IS NULL OR ("source" NOT IN ('DIRECT', 'OTHER') AND "externalReservationId" IS NOT NULL)
);

CREATE UNIQUE INDEX "reservations_ota_owner_key"
  ON "reservations" ("tenantId", "propertyId", "id", "otaAccountId");
CREATE INDEX "reservations_ota_account_idx" ON "reservations" ("tenantId", "propertyId", "otaAccountId");

ALTER TABLE "ota_reservation_bindings" ADD CONSTRAINT "ota_bindings_reservation_owner_fkey"
  FOREIGN KEY ("tenantId", "propertyId", "reservationId", "accountId")
  REFERENCES "reservations" ("tenantId", "propertyId", "id", "otaAccountId") ON DELETE NO ACTION ON UPDATE RESTRICT;

CREATE FUNCTION "prevent_ota_reservation_owner_change"() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF ROW(OLD."tenantId", OLD."propertyId", OLD."otaAccountId")
     IS DISTINCT FROM ROW(NEW."tenantId", NEW."propertyId", NEW."otaAccountId") THEN
    RAISE EXCEPTION 'Canonical OTA reservation ownership is immutable'
      USING ERRCODE = '23514', CONSTRAINT = 'chk_ota_reservation_owner_immutable';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "prevent_ota_reservation_owner_change"
  BEFORE UPDATE OF "tenantId", "propertyId", "otaAccountId" ON "reservations"
  FOR EACH ROW WHEN (OLD."otaAccountId" IS NOT NULL)
  EXECUTE FUNCTION "prevent_ota_reservation_owner_change"();

COMMIT;
