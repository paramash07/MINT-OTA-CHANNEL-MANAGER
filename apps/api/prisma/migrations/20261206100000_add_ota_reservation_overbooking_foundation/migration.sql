-- Phase 8G.1: Additive database foundation for OTA reservation ingestion & overbooking tracking.
-- No existing columns, rows, constraints, or indexes are removed or renamed.

-- Guard: refuse to proceed if existing rows violate the partial unique index on
-- (tenantId, source, externalReservationId) for non-null externalReservationId values.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM "reservations"
    WHERE "externalReservationId" IS NOT NULL
    GROUP BY "tenantId", "source", "externalReservationId"
    HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION 'reservations contains duplicate non-null (tenantId, source, externalReservationId) rows; resolve duplicates before applying this migration';
  END IF;
END $$;

-- 1. Enum for per-night reservation allocation lifecycle.
CREATE TYPE "ReservationAllocationStatus" AS ENUM ('ACTIVE', 'RELEASED');

-- 2. Extend reservations with overbooking flag, opaque external event version,
--    composite (tenantId, propertyId, id) unique key for strict child FK binding,
--    overbooking filter index, and partial unique index for OTA externalReservationId.
ALTER TABLE "reservations"
  ADD COLUMN "hasOverbooking" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "lastExternalEventVersion" VARCHAR(100);

CREATE UNIQUE INDEX "reservations_tenantId_propertyId_id_key"
  ON "reservations"("tenantId", "propertyId", "id");

CREATE INDEX "reservations_tenantId_propertyId_hasOverbooking_idx"
  ON "reservations"("tenantId", "propertyId", "hasOverbooking");

CREATE UNIQUE INDEX "reservations_tenantId_source_externalReservationId_uq"
  ON "reservations"("tenantId", "source", "externalReservationId")
  WHERE "externalReservationId" IS NOT NULL;

-- 3. Per-night reservation inventory allocation & overbooking shortfall ledger.
CREATE TABLE "reservation_inventory_allocations" (
  "id" UUID NOT NULL,
  "tenantId" UUID NOT NULL,
  "propertyId" UUID NOT NULL,
  "reservationId" UUID NOT NULL,
  "roomTypeId" UUID NOT NULL,
  "inventoryDate" DATE NOT NULL,
  "requestedQty" INTEGER NOT NULL,
  "allocatedQty" INTEGER NOT NULL,
  "overbookedQty" INTEGER NOT NULL,
  "status" "ReservationAllocationStatus" NOT NULL DEFAULT 'ACTIVE',
  "releasedAt" TIMESTAMPTZ(6),
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(6) NOT NULL,

  CONSTRAINT "reservation_inventory_allocations_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "chk_res_alloc_requested_positive" CHECK ("requestedQty" >= 1),
  CONSTRAINT "chk_res_alloc_allocated_non_negative" CHECK ("allocatedQty" >= 0),
  CONSTRAINT "chk_res_alloc_overbooked_non_negative" CHECK ("overbookedQty" >= 0),
  CONSTRAINT "chk_res_alloc_balance" CHECK ("allocatedQty" + "overbookedQty" = "requestedQty")
);

CREATE UNIQUE INDEX "reservation_inventory_allocations_reservationId_roomTypeId_inventoryDate_key"
  ON "reservation_inventory_allocations"("reservationId", "roomTypeId", "inventoryDate");

CREATE INDEX "reservation_inventory_allocations_tenantId_propertyId_inventoryDate_idx"
  ON "reservation_inventory_allocations"("tenantId", "propertyId", "inventoryDate");

CREATE INDEX "reservation_inventory_allocations_tenantId_reservationId_status_idx"
  ON "reservation_inventory_allocations"("tenantId", "reservationId", "status");

ALTER TABLE "reservation_inventory_allocations"
  ADD CONSTRAINT "reservation_inventory_allocations_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "reservation_inventory_allocations_tenantId_propertyId_fkey"
    FOREIGN KEY ("tenantId", "propertyId") REFERENCES "properties"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "reservation_inventory_allocations_tenantId_propertyId_reserv_fkey"
    FOREIGN KEY ("tenantId", "propertyId", "reservationId") REFERENCES "reservations"("tenantId", "propertyId", "id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "reservation_inventory_allocations_tenantId_propertyId_roomTy_fkey"
    FOREIGN KEY ("tenantId", "propertyId", "roomTypeId") REFERENCES "room_types"("tenantId", "propertyId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

