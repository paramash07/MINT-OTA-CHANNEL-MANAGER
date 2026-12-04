-- Phase 8C.2: bind each OTA room mapping to an account of the SAME property.
-- The room type foreign key already covers (tenantId, propertyId, roomTypeId), but the
-- account foreign key only covered (tenantId, accountId), so a mapping for property X
-- could reference property Y's account. No columns or rows are removed.
-- Relies on "ota_channel_accounts_tenantId_propertyId_id_key" from 20261204100000.

-- Refuse to continue if existing data already violates the new rule.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM "ota_room_mappings" m
    JOIN "ota_channel_accounts" a
      ON a."tenantId" = m."tenantId" AND a."id" = m."accountId"
    WHERE a."propertyId" <> m."propertyId"
  ) THEN
    RAISE EXCEPTION 'ota_room_mappings contains rows whose propertyId differs from their OTA account propertyId; resolve them before applying this migration';
  END IF;
END $$;

ALTER TABLE "ota_room_mappings"
  ADD CONSTRAINT "ota_room_mappings_account_property_fkey"
    FOREIGN KEY ("tenantId", "propertyId", "accountId")
    REFERENCES "ota_channel_accounts"("tenantId", "propertyId", "id")
    ON DELETE CASCADE ON UPDATE CASCADE;

-- The (tenantId, accountId) foreign key is fully implied by the stricter one above.
ALTER TABLE "ota_room_mappings"
  DROP CONSTRAINT "ota_room_mappings_account_fkey";
