-- CreateTable
CREATE TABLE "inventory_days" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "propertyId" UUID NOT NULL,
    "roomTypeId" UUID NOT NULL,
    "inventoryDate" DATE NOT NULL,
    "totalRooms" INTEGER NOT NULL,
    "blockedRooms" INTEGER NOT NULL DEFAULT 0,
    "reservedRooms" INTEGER NOT NULL DEFAULT 0,
    "availableRooms" INTEGER NOT NULL,
    "stopSell" BOOLEAN NOT NULL DEFAULT false,
    "minimumStay" INTEGER NOT NULL DEFAULT 1,
    "maximumStay" INTEGER,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "inventory_days_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inventory_idempotency_keys" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "endpoint" VARCHAR(100) NOT NULL,
    "idempotencyKey" VARCHAR(128) NOT NULL,
    "responseJson" JSONB NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "inventory_idempotency_keys_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "inventory_days_tenantId_propertyId_inventoryDate_idx" ON "inventory_days"("tenantId", "propertyId", "inventoryDate");

-- CreateIndex
CREATE INDEX "inventory_days_roomTypeId_inventoryDate_idx" ON "inventory_days"("roomTypeId", "inventoryDate");

-- CreateIndex
CREATE UNIQUE INDEX "inventory_days_tenantId_propertyId_roomTypeId_inventoryDate_key" ON "inventory_days"("tenantId", "propertyId", "roomTypeId", "inventoryDate");

-- CreateIndex
CREATE INDEX "inventory_idempotency_keys_createdAt_idx" ON "inventory_idempotency_keys"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "inventory_idempotency_keys_tenantId_endpoint_idempotencyKey_key" ON "inventory_idempotency_keys"("tenantId", "endpoint", "idempotencyKey");

-- AddForeignKey
ALTER TABLE "inventory_days" ADD CONSTRAINT "inventory_days_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_days" ADD CONSTRAINT "inventory_days_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "properties"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_days" ADD CONSTRAINT "inventory_days_roomTypeId_fkey" FOREIGN KEY ("roomTypeId") REFERENCES "room_types"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Phase 5 Inventory Integrity CHECK Constraints
ALTER TABLE "inventory_days"
  ADD CONSTRAINT "chk_inventory_non_negative"
    CHECK ("totalRooms" >= 0 AND "blockedRooms" >= 0 AND "reservedRooms" >= 0 AND "availableRooms" >= 0),
  ADD CONSTRAINT "chk_inventory_available_le_total"
    CHECK ("availableRooms" <= "totalRooms"),
  ADD CONSTRAINT "chk_inventory_balance"
    CHECK ("availableRooms" = "totalRooms" - "blockedRooms" - "reservedRooms"),
  ADD CONSTRAINT "chk_inventory_stay_bounds"
    CHECK ("minimumStay" >= 1 AND ("maximumStay" IS NULL OR "maximumStay" >= "minimumStay"));
