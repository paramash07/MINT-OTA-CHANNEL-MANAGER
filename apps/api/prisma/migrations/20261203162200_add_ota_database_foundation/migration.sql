-- CreateEnum
CREATE TYPE "OtaProviderCode" AS ENUM ('BOOKING_COM', 'MAKEMYTRIP', 'GOIBIBO', 'AGODA', 'EXPEDIA', 'AIRBNB');

-- CreateEnum
CREATE TYPE "OtaChannelAccountStatus" AS ENUM ('DISCONNECTED', 'CONNECTING', 'CONNECTED', 'ERROR', 'DISABLED');

-- CreateEnum
CREATE TYPE "OtaMappingStatus" AS ENUM ('ACTIVE', 'INACTIVE', 'INVALID');

-- CreateEnum
CREATE TYPE "OtaSyncDirection" AS ENUM ('OUTBOUND', 'INBOUND');

-- CreateEnum
CREATE TYPE "OtaSyncEntityType" AS ENUM ('INVENTORY', 'RATE', 'RESERVATION', 'CONNECTION', 'CATALOG');

-- CreateEnum
CREATE TYPE "OtaSyncJobStatus" AS ENUM ('QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED', 'CANCELLED', 'DEAD_LETTERED');

-- CreateEnum
CREATE TYPE "OtaWebhookStatus" AS ENUM ('RECEIVED', 'VERIFIED', 'REJECTED', 'QUEUED', 'PROCESSED', 'DUPLICATE', 'FAILED');

-- CreateEnum
CREATE TYPE "OtaWebhookEventType" AS ENUM ('RESERVATION_NEW', 'RESERVATION_MODIFY', 'RESERVATION_CANCEL', 'PROPERTY_UPDATE', 'OTHER');

-- Add tenant-scoped composite uniqueness so OTA relations cannot cross tenant boundaries.
CREATE UNIQUE INDEX "properties_tenantId_id_key" ON "properties"("tenantId", "id");
CREATE UNIQUE INDEX "room_types_tenantId_propertyId_id_key" ON "room_types"("tenantId", "propertyId", "id");
CREATE UNIQUE INDEX "rate_plans_tenantId_propertyId_id_key" ON "rate_plans"("tenantId", "propertyId", "id");
CREATE UNIQUE INDEX "reservations_tenantId_id_key" ON "reservations"("tenantId", "id");

-- CreateTable
CREATE TABLE "ota_providers" (
    "id" UUID NOT NULL,
    "code" "OtaProviderCode" NOT NULL,
    "name" VARCHAR(150) NOT NULL,
    "description" VARCHAR(500),
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "capabilities" JSONB,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "ota_providers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ota_channel_accounts" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "propertyId" UUID NOT NULL,
    "providerId" UUID NOT NULL,
    "status" "OtaChannelAccountStatus" NOT NULL DEFAULT 'DISCONNECTED',
    "lastHealthCheckAt" TIMESTAMPTZ(6),
    "lastSuccessfulSyncAt" TIMESTAMPTZ(6),
    "lastErrorCode" VARCHAR(100),
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "ota_channel_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ota_property_mappings" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "accountId" UUID NOT NULL,
    "propertyId" UUID NOT NULL,
    "externalPropertyId" VARCHAR(150) NOT NULL,
    "externalPropertyName" VARCHAR(255),
    "status" "OtaMappingStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "ota_property_mappings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ota_room_mappings" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "accountId" UUID NOT NULL,
    "propertyId" UUID NOT NULL,
    "roomTypeId" UUID NOT NULL,
    "externalRoomId" VARCHAR(150) NOT NULL,
    "externalRoomName" VARCHAR(255),
    "status" "OtaMappingStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "ota_room_mappings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ota_rate_plan_mappings" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "accountId" UUID NOT NULL,
    "propertyId" UUID NOT NULL,
    "roomTypeId" UUID NOT NULL,
    "ratePlanId" UUID NOT NULL,
    "externalRatePlanId" VARCHAR(150) NOT NULL,
    "externalRatePlanName" VARCHAR(255),
    "status" "OtaMappingStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "ota_rate_plan_mappings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ota_sync_jobs" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "accountId" UUID NOT NULL,
    "propertyId" UUID NOT NULL,
    "direction" "OtaSyncDirection" NOT NULL,
    "entityType" "OtaSyncEntityType" NOT NULL,
    "entityId" VARCHAR(150),
    "idempotencyKey" VARCHAR(128) NOT NULL,
    "payloadHash" VARCHAR(64) NOT NULL,
    "status" "OtaSyncJobStatus" NOT NULL DEFAULT 'QUEUED',
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "maxAttempts" INTEGER NOT NULL DEFAULT 5,
    "nextAttemptAt" TIMESTAMPTZ(6),
    "lastAttemptAt" TIMESTAMPTZ(6),
    "lastErrorCode" VARCHAR(100),
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "ota_sync_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ota_sync_history" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "accountId" UUID NOT NULL,
    "propertyId" UUID NOT NULL,
    "jobId" UUID,
    "direction" "OtaSyncDirection" NOT NULL,
    "entityType" "OtaSyncEntityType" NOT NULL,
    "idempotencyKey" VARCHAR(128) NOT NULL,
    "status" "OtaSyncJobStatus" NOT NULL,
    "attemptCount" INTEGER NOT NULL,
    "httpStatus" INTEGER,
    "errorCode" VARCHAR(100),
    "errorMessage" VARCHAR(1000),
    "payloadSummaryJson" JSONB,
    "startedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMPTZ(6),
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ota_sync_history_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ota_webhook_events" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "accountId" UUID NOT NULL,
    "propertyId" UUID NOT NULL,
    "reservationId" UUID,
    "externalEventId" VARCHAR(150) NOT NULL,
    "eventType" "OtaWebhookEventType" NOT NULL,
    "payloadHash" VARCHAR(64) NOT NULL,
    "status" "OtaWebhookStatus" NOT NULL DEFAULT 'RECEIVED',
    "signatureValid" BOOLEAN,
    "receivedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processedAt" TIMESTAMPTZ(6),
    "lastErrorCode" VARCHAR(100),
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "ota_webhook_events_pkey" PRIMARY KEY ("id")
);

-- Unique indexes
CREATE UNIQUE INDEX "ota_providers_code_key" ON "ota_providers"("code");
CREATE UNIQUE INDEX "ota_channel_accounts_tenantId_id_key" ON "ota_channel_accounts"("tenantId", "id");
CREATE UNIQUE INDEX "ota_channel_accounts_tenantId_propertyId_providerId_key" ON "ota_channel_accounts"("tenantId", "propertyId", "providerId");
CREATE INDEX "ota_channel_accounts_tenantId_status_idx" ON "ota_channel_accounts"("tenantId", "status");
CREATE INDEX "ota_channel_accounts_tenantId_propertyId_idx" ON "ota_channel_accounts"("tenantId", "propertyId");

CREATE UNIQUE INDEX "ota_property_mappings_tenantId_accountId_propertyId_key" ON "ota_property_mappings"("tenantId", "accountId", "propertyId");
CREATE UNIQUE INDEX "ota_property_mappings_tenantId_accountId_externalPropertyId_key" ON "ota_property_mappings"("tenantId", "accountId", "externalPropertyId");
CREATE INDEX "ota_property_mappings_tenantId_propertyId_status_idx" ON "ota_property_mappings"("tenantId", "propertyId", "status");

CREATE UNIQUE INDEX "ota_room_mappings_tenantId_accountId_roomTypeId_key" ON "ota_room_mappings"("tenantId", "accountId", "roomTypeId");
CREATE UNIQUE INDEX "ota_room_mappings_tenantId_accountId_externalRoomId_key" ON "ota_room_mappings"("tenantId", "accountId", "externalRoomId");
CREATE INDEX "ota_room_mappings_tenantId_propertyId_status_idx" ON "ota_room_mappings"("tenantId", "propertyId", "status");

CREATE UNIQUE INDEX "ota_rate_plan_mappings_tenantId_accountId_roomTypeId_ratePlanId_key" ON "ota_rate_plan_mappings"("tenantId", "accountId", "roomTypeId", "ratePlanId");
CREATE UNIQUE INDEX "ota_rate_plan_mappings_tenantId_accountId_externalRatePlanId_key" ON "ota_rate_plan_mappings"("tenantId", "accountId", "externalRatePlanId");
CREATE INDEX "ota_rate_plan_mappings_tenantId_propertyId_status_idx" ON "ota_rate_plan_mappings"("tenantId", "propertyId", "status");

CREATE UNIQUE INDEX "ota_sync_jobs_tenantId_idempotencyKey_key" ON "ota_sync_jobs"("tenantId", "idempotencyKey");
CREATE UNIQUE INDEX "ota_sync_jobs_tenantId_id_key" ON "ota_sync_jobs"("tenantId", "id");
CREATE INDEX "ota_sync_jobs_tenantId_accountId_status_nextAttemptAt_idx" ON "ota_sync_jobs"("tenantId", "accountId", "status", "nextAttemptAt");
CREATE INDEX "ota_sync_jobs_tenantId_propertyId_createdAt_idx" ON "ota_sync_jobs"("tenantId", "propertyId", "createdAt");

CREATE UNIQUE INDEX "ota_sync_history_tenantId_jobId_attemptCount_key" ON "ota_sync_history"("tenantId", "jobId", "attemptCount");
CREATE INDEX "ota_sync_history_tenantId_accountId_createdAt_idx" ON "ota_sync_history"("tenantId", "accountId", "createdAt");
CREATE INDEX "ota_sync_history_tenantId_propertyId_direction_status_idx" ON "ota_sync_history"("tenantId", "propertyId", "direction", "status");
CREATE INDEX "ota_sync_history_tenantId_idempotencyKey_idx" ON "ota_sync_history"("tenantId", "idempotencyKey");

CREATE UNIQUE INDEX "ota_webhook_events_tenantId_accountId_externalEventId_key" ON "ota_webhook_events"("tenantId", "accountId", "externalEventId");
CREATE INDEX "ota_webhook_events_tenantId_propertyId_receivedAt_idx" ON "ota_webhook_events"("tenantId", "propertyId", "receivedAt");
CREATE INDEX "ota_webhook_events_tenantId_status_receivedAt_idx" ON "ota_webhook_events"("tenantId", "status", "receivedAt");

-- Provider catalog seed
INSERT INTO "ota_providers" ("id", "code", "name", "isActive", "updatedAt")
VALUES
  ('10000000-0000-4000-8000-000000000001', 'BOOKING_COM', 'Booking.com', true, CURRENT_TIMESTAMP),
  ('10000000-0000-4000-8000-000000000002', 'MAKEMYTRIP', 'MakeMyTrip', true, CURRENT_TIMESTAMP),
  ('10000000-0000-4000-8000-000000000003', 'GOIBIBO', 'Goibibo', true, CURRENT_TIMESTAMP),
  ('10000000-0000-4000-8000-000000000004', 'AGODA', 'Agoda', true, CURRENT_TIMESTAMP),
  ('10000000-0000-4000-8000-000000000005', 'EXPEDIA', 'Expedia', true, CURRENT_TIMESTAMP),
  ('10000000-0000-4000-8000-000000000006', 'AIRBNB', 'Airbnb', true, CURRENT_TIMESTAMP)
ON CONFLICT ("code") DO NOTHING;

-- Foreign keys
ALTER TABLE "ota_channel_accounts"
  ADD CONSTRAINT "ota_channel_accounts_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "ota_channel_accounts_property_fkey" FOREIGN KEY ("tenantId", "propertyId") REFERENCES "properties"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "ota_channel_accounts_providerId_fkey" FOREIGN KEY ("providerId") REFERENCES "ota_providers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "ota_property_mappings"
  ADD CONSTRAINT "ota_property_mappings_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "ota_property_mappings_account_fkey" FOREIGN KEY ("tenantId", "accountId") REFERENCES "ota_channel_accounts"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "ota_property_mappings_property_fkey" FOREIGN KEY ("tenantId", "propertyId") REFERENCES "properties"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ota_room_mappings"
  ADD CONSTRAINT "ota_room_mappings_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "ota_room_mappings_account_fkey" FOREIGN KEY ("tenantId", "accountId") REFERENCES "ota_channel_accounts"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "ota_room_mappings_property_fkey" FOREIGN KEY ("tenantId", "propertyId") REFERENCES "properties"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "ota_room_mappings_roomType_fkey" FOREIGN KEY ("tenantId", "propertyId", "roomTypeId") REFERENCES "room_types"("tenantId", "propertyId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ota_rate_plan_mappings"
  ADD CONSTRAINT "ota_rate_plan_mappings_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "ota_rate_plan_mappings_account_fkey" FOREIGN KEY ("tenantId", "accountId") REFERENCES "ota_channel_accounts"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "ota_rate_plan_mappings_property_fkey" FOREIGN KEY ("tenantId", "propertyId") REFERENCES "properties"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "ota_rate_plan_mappings_roomType_fkey" FOREIGN KEY ("tenantId", "propertyId", "roomTypeId") REFERENCES "room_types"("tenantId", "propertyId", "id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "ota_rate_plan_mappings_ratePlan_fkey" FOREIGN KEY ("tenantId", "propertyId", "ratePlanId") REFERENCES "rate_plans"("tenantId", "propertyId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ota_sync_jobs"
  ADD CONSTRAINT "ota_sync_jobs_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "ota_sync_jobs_account_fkey" FOREIGN KEY ("tenantId", "accountId") REFERENCES "ota_channel_accounts"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "ota_sync_jobs_property_fkey" FOREIGN KEY ("tenantId", "propertyId") REFERENCES "properties"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ota_sync_history"
  ADD CONSTRAINT "ota_sync_history_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "ota_sync_history_account_fkey" FOREIGN KEY ("tenantId", "accountId") REFERENCES "ota_channel_accounts"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "ota_sync_history_property_fkey" FOREIGN KEY ("tenantId", "propertyId") REFERENCES "properties"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "ota_sync_history_job_fkey" FOREIGN KEY ("tenantId", "jobId") REFERENCES "ota_sync_jobs"("tenantId", "id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "ota_webhook_events"
  ADD CONSTRAINT "ota_webhook_events_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "ota_webhook_events_account_fkey" FOREIGN KEY ("tenantId", "accountId") REFERENCES "ota_channel_accounts"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "ota_webhook_events_property_fkey" FOREIGN KEY ("tenantId", "propertyId") REFERENCES "properties"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "ota_webhook_events_reservation_fkey" FOREIGN KEY ("tenantId", "reservationId") REFERENCES "reservations"("tenantId", "id") ON DELETE SET NULL ON UPDATE CASCADE;
