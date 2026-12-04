-- Phase 8C.3: OTA rate-plan mapping integrity.
-- 1. Bind each rate-plan mapping to an account of the SAME property. The account
--    foreign key previously covered only (tenantId, accountId).
-- 2. Require a room mapping for the same (tenantId, accountId, roomTypeId), so every
--    rate-plan mapping has an external room identity to pair with.
-- The (tenantId, accountId, externalRatePlanId) unique key is intentionally unchanged.
-- No columns or rows are removed. Relies on "ota_channel_accounts_tenantId_propertyId_id_key"
-- (20261204100000) and "ota_room_mappings_tenantId_accountId_roomTypeId_key" (8A).

-- Refuse to continue if existing data already violates either rule.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM "ota_rate_plan_mappings" m
    JOIN "ota_channel_accounts" a
      ON a."tenantId" = m."tenantId" AND a."id" = m."accountId"
    WHERE a."propertyId" <> m."propertyId"
  ) THEN
    RAISE EXCEPTION 'ota_rate_plan_mappings contains rows whose propertyId differs from their OTA account propertyId; resolve them before applying this migration';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM "ota_rate_plan_mappings" m
    LEFT JOIN "ota_room_mappings" r
      ON r."tenantId" = m."tenantId"
     AND r."accountId" = m."accountId"
     AND r."roomTypeId" = m."roomTypeId"
    WHERE r."id" IS NULL
  ) THEN
    RAISE EXCEPTION 'ota_rate_plan_mappings contains rows without a room mapping for the same account and room type; resolve them before applying this migration';
  END IF;
END $$;

ALTER TABLE "ota_rate_plan_mappings"
  ADD CONSTRAINT "ota_rate_plan_mappings_account_property_fkey"
    FOREIGN KEY ("tenantId", "propertyId", "accountId")
    REFERENCES "ota_channel_accounts"("tenantId", "propertyId", "id")
    ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ota_rate_plan_mappings"
  ADD CONSTRAINT "ota_rate_plan_mappings_room_mapping_fkey"
    FOREIGN KEY ("tenantId", "accountId", "roomTypeId")
    REFERENCES "ota_room_mappings"("tenantId", "accountId", "roomTypeId")
    ON DELETE CASCADE ON UPDATE CASCADE;

-- The (tenantId, accountId) foreign key is fully implied by the stricter account key above.
ALTER TABLE "ota_rate_plan_mappings"
  DROP CONSTRAINT "ota_rate_plan_mappings_account_fkey";
