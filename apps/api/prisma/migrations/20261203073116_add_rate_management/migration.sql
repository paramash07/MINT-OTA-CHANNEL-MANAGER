-- CreateEnum
CREATE TYPE "MealPlan" AS ENUM ('ROOM_ONLY', 'BREAKFAST_INCLUDED', 'HALF_BOARD', 'FULL_BOARD', 'ALL_INCLUSIVE');

-- CreateTable
CREATE TABLE "rate_plans" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "propertyId" UUID NOT NULL,
    "roomTypeId" UUID,
    "code" VARCHAR(32) NOT NULL,
    "name" VARCHAR(150) NOT NULL,
    "description" VARCHAR(500),
    "mealPlan" "MealPlan" NOT NULL DEFAULT 'ROOM_ONLY',
    "isRefundable" BOOLEAN NOT NULL DEFAULT true,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "rate_plans_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rate_days" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "propertyId" UUID NOT NULL,
    "roomTypeId" UUID NOT NULL,
    "ratePlanId" UUID NOT NULL,
    "rateDate" DATE NOT NULL,
    "baseRate" DECIMAL(12,2) NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "minRate" DECIMAL(12,2),
    "maxRate" DECIMAL(12,2),
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "rate_days_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rate_audit_logs" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "propertyId" UUID NOT NULL,
    "roomTypeId" UUID NOT NULL,
    "ratePlanId" UUID NOT NULL,
    "actorUserId" UUID,
    "rateDate" DATE NOT NULL,
    "previousRate" DECIMAL(12,2),
    "newRate" DECIMAL(12,2) NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "reason" VARCHAR(255),
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "rate_audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rate_idempotency_keys" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "endpoint" VARCHAR(100) NOT NULL,
    "idempotencyKey" VARCHAR(128) NOT NULL,
    "responseJson" JSONB NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "rate_idempotency_keys_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "rate_plans_tenantId_propertyId_idx" ON "rate_plans"("tenantId", "propertyId");

-- CreateIndex
CREATE INDEX "rate_plans_tenantId_propertyId_isActive_idx" ON "rate_plans"("tenantId", "propertyId", "isActive");

-- CreateIndex
CREATE UNIQUE INDEX "rate_plans_propertyId_code_key" ON "rate_plans"("propertyId", "code");

-- CreateIndex
CREATE INDEX "rate_days_tenantId_propertyId_rateDate_idx" ON "rate_days"("tenantId", "propertyId", "rateDate");

-- CreateIndex
CREATE INDEX "rate_days_roomTypeId_ratePlanId_rateDate_idx" ON "rate_days"("roomTypeId", "ratePlanId", "rateDate");

-- CreateIndex
CREATE UNIQUE INDEX "rate_days_tenantId_propertyId_roomTypeId_ratePlanId_rateDat_key" ON "rate_days"("tenantId", "propertyId", "roomTypeId", "ratePlanId", "rateDate");

-- CreateIndex
CREATE INDEX "rate_audit_logs_tenantId_propertyId_createdAt_idx" ON "rate_audit_logs"("tenantId", "propertyId", "createdAt");

-- CreateIndex
CREATE INDEX "rate_audit_logs_roomTypeId_ratePlanId_rateDate_idx" ON "rate_audit_logs"("roomTypeId", "ratePlanId", "rateDate");

-- CreateIndex
CREATE INDEX "rate_idempotency_keys_createdAt_idx" ON "rate_idempotency_keys"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "rate_idempotency_keys_tenantId_endpoint_idempotencyKey_key" ON "rate_idempotency_keys"("tenantId", "endpoint", "idempotencyKey");

-- AddForeignKey
ALTER TABLE "rate_plans" ADD CONSTRAINT "rate_plans_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rate_plans" ADD CONSTRAINT "rate_plans_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "properties"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rate_plans" ADD CONSTRAINT "rate_plans_roomTypeId_fkey" FOREIGN KEY ("roomTypeId") REFERENCES "room_types"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rate_days" ADD CONSTRAINT "rate_days_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rate_days" ADD CONSTRAINT "rate_days_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "properties"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rate_days" ADD CONSTRAINT "rate_days_roomTypeId_fkey" FOREIGN KEY ("roomTypeId") REFERENCES "room_types"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rate_days" ADD CONSTRAINT "rate_days_ratePlanId_fkey" FOREIGN KEY ("ratePlanId") REFERENCES "rate_plans"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rate_audit_logs" ADD CONSTRAINT "rate_audit_logs_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rate_audit_logs" ADD CONSTRAINT "rate_audit_logs_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "properties"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rate_audit_logs" ADD CONSTRAINT "rate_audit_logs_roomTypeId_fkey" FOREIGN KEY ("roomTypeId") REFERENCES "room_types"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rate_audit_logs" ADD CONSTRAINT "rate_audit_logs_ratePlanId_fkey" FOREIGN KEY ("ratePlanId") REFERENCES "rate_plans"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rate_audit_logs" ADD CONSTRAINT "rate_audit_logs_actorUserId_fkey" FOREIGN KEY ("actorUserId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Phase 6 Rate Integrity CHECK Constraints
ALTER TABLE "rate_days"
  ADD CONSTRAINT "chk_rate_positive"
    CHECK ("baseRate" > 0),
  ADD CONSTRAINT "chk_rate_min_positive"
    CHECK ("minRate" IS NULL OR "minRate" > 0),
  ADD CONSTRAINT "chk_rate_max_bounds"
    CHECK ("maxRate" IS NULL OR ("maxRate" > 0 AND ("minRate" IS NULL OR "maxRate" >= "minRate"))),
  ADD CONSTRAINT "chk_rate_within_bounds"
    CHECK (("minRate" IS NULL OR "baseRate" >= "minRate") AND ("maxRate" IS NULL OR "baseRate" <= "maxRate"));
