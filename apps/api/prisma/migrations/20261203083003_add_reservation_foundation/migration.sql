-- CreateEnum
CREATE TYPE "ReservationSource" AS ENUM ('DIRECT', 'BOOKING_COM', 'MAKEMYTRIP', 'GOIBIBO', 'AGODA', 'EXPEDIA', 'AIRBNB', 'OTHER');

-- CreateEnum
CREATE TYPE "ReservationStatus" AS ENUM ('CONFIRMED', 'MODIFIED', 'CANCELLED', 'UNMAPPED_ATTENTION_REQUIRED');

-- CreateEnum
CREATE TYPE "ReservationEventType" AS ENUM ('NEW', 'MODIFY', 'CANCEL');

-- CreateEnum
CREATE TYPE "ReservationEventStatus" AS ENUM ('PROCESSED', 'DUPLICATE', 'FAILED');

-- CreateTable
CREATE TABLE "reservations" (
    "id" UUID NOT NULL,
    "reservationCode" VARCHAR(40) NOT NULL,
    "tenantId" UUID NOT NULL,
    "propertyId" UUID NOT NULL,
    "source" "ReservationSource" NOT NULL DEFAULT 'DIRECT',
    "externalReservationId" VARCHAR(150),
    "status" "ReservationStatus" NOT NULL DEFAULT 'CONFIRMED',
    "checkInDate" DATE NOT NULL,
    "checkOutDate" DATE NOT NULL,
    "nights" INTEGER NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "totalAmount" DECIMAL(12,2) NOT NULL,
    "guestName" VARCHAR(150) NOT NULL,
    "guestEmail" VARCHAR(255),
    "guestPhone" VARCHAR(32),
    "specialRequests" VARCHAR(1000),
    "bookedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "cancelledAt" TIMESTAMPTZ(6),
    "cancellationReason" VARCHAR(500),
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "reservations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reservation_rooms" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "reservationId" UUID NOT NULL,
    "roomTypeId" UUID NOT NULL,
    "ratePlanId" UUID,
    "quantity" INTEGER NOT NULL,
    "adults" INTEGER NOT NULL DEFAULT 1,
    "children" INTEGER NOT NULL DEFAULT 0,
    "nightlyRatesJson" JSONB NOT NULL,
    "subtotalAmount" DECIMAL(12,2) NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "reservation_rooms_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reservation_events" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "reservationId" UUID,
    "source" "ReservationSource" NOT NULL,
    "externalEventId" VARCHAR(150) NOT NULL,
    "eventType" "ReservationEventType" NOT NULL,
    "payloadHash" VARCHAR(64) NOT NULL,
    "status" "ReservationEventStatus" NOT NULL DEFAULT 'PROCESSED',
    "processedAt" TIMESTAMPTZ(6),
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "reservation_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "reservations_reservationCode_key" ON "reservations"("reservationCode");

-- CreateIndex
CREATE INDEX "reservations_tenantId_propertyId_checkInDate_idx" ON "reservations"("tenantId", "propertyId", "checkInDate");

-- CreateIndex
CREATE INDEX "reservations_tenantId_propertyId_status_idx" ON "reservations"("tenantId", "propertyId", "status");

-- CreateIndex
CREATE INDEX "reservations_tenantId_source_externalReservationId_idx" ON "reservations"("tenantId", "source", "externalReservationId");

-- CreateIndex
CREATE INDEX "reservation_rooms_tenantId_reservationId_idx" ON "reservation_rooms"("tenantId", "reservationId");

-- CreateIndex
CREATE INDEX "reservation_rooms_tenantId_roomTypeId_idx" ON "reservation_rooms"("tenantId", "roomTypeId");

-- CreateIndex
CREATE INDEX "reservation_events_tenantId_reservationId_idx" ON "reservation_events"("tenantId", "reservationId");

-- CreateIndex
CREATE UNIQUE INDEX "reservation_events_tenantId_source_externalEventId_key" ON "reservation_events"("tenantId", "source", "externalEventId");

-- AddForeignKey
ALTER TABLE "reservations" ADD CONSTRAINT "reservations_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reservations" ADD CONSTRAINT "reservations_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "properties"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reservation_rooms" ADD CONSTRAINT "reservation_rooms_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reservation_rooms" ADD CONSTRAINT "reservation_rooms_reservationId_fkey" FOREIGN KEY ("reservationId") REFERENCES "reservations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reservation_rooms" ADD CONSTRAINT "reservation_rooms_roomTypeId_fkey" FOREIGN KEY ("roomTypeId") REFERENCES "room_types"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reservation_rooms" ADD CONSTRAINT "reservation_rooms_ratePlanId_fkey" FOREIGN KEY ("ratePlanId") REFERENCES "rate_plans"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reservation_events" ADD CONSTRAINT "reservation_events_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reservation_events" ADD CONSTRAINT "reservation_events_reservationId_fkey" FOREIGN KEY ("reservationId") REFERENCES "reservations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Phase 7A Reservation Integrity Constraints & Partial Unique Index
CREATE UNIQUE INDEX "reservations_tenant_prop_source_ext_id_key"
  ON "reservations" ("tenantId", "propertyId", "source", "externalReservationId")
  WHERE "externalReservationId" IS NOT NULL;

ALTER TABLE "reservations"
  ADD CONSTRAINT "chk_reservation_dates"
    CHECK ("checkOutDate" > "checkInDate"),
  ADD CONSTRAINT "chk_reservation_nights"
    CHECK ("nights" >= 1),
  ADD CONSTRAINT "chk_reservation_total_non_negative"
    CHECK ("totalAmount" >= 0),
  ADD CONSTRAINT "chk_reservation_currency_len"
    CHECK (char_length("currency") = 3);

ALTER TABLE "reservation_rooms"
  ADD CONSTRAINT "chk_reservation_room_quantity"
    CHECK ("quantity" >= 1),
  ADD CONSTRAINT "chk_reservation_room_guests"
    CHECK ("adults" >= 1 AND "children" >= 0),
  ADD CONSTRAINT "chk_reservation_room_subtotal"
    CHECK ("subtotalAmount" >= 0);
