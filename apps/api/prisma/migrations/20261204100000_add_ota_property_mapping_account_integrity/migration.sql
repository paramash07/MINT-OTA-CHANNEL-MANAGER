-- Phase 8C.1: bind each OTA property mapping to an account of the SAME property.
-- Previously the mapping -> account foreign key only covered (tenantId, accountId),
-- so the database allowed a mapping for property X to reference property Y's account.
-- No columns or rows are removed by this migration.

-- Refuse to continue if existing data already violates the new rule.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM "ota_property_mappings" m
    JOIN "ota_channel_accounts" a
      ON a."tenantId" = m."tenantId" AND a."id" = m."accountId"
    WHERE a."propertyId" <> m."propertyId"
  ) THEN
    RAISE EXCEPTION 'ota_property_mappings contains rows whose propertyId differs from their OTA account propertyId; resolve them before applying this migration';
  END IF;
END $$;

-- Composite key that lets child tables reference (tenant, property, account) together.
CREATE UNIQUE INDEX "ota_channel_accounts_tenantId_propertyId_id_key"
  ON "ota_channel_accounts"("tenantId", "propertyId", "id");

ALTER TABLE "ota_property_mappings"
  ADD CONSTRAINT "ota_property_mappings_account_property_fkey"
    FOREIGN KEY ("tenantId", "propertyId", "accountId")
    REFERENCES "ota_channel_accounts"("tenantId", "propertyId", "id")
    ON DELETE CASCADE ON UPDATE CASCADE;

-- The (tenantId, accountId) foreign key is fully implied by the stricter one above.
ALTER TABLE "ota_property_mappings"
  DROP CONSTRAINT "ota_property_mappings_account_fkey";
