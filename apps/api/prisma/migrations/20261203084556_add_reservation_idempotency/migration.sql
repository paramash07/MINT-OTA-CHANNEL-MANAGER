-- CreateTable
CREATE TABLE "reservation_idempotency_keys" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "endpoint" VARCHAR(100) NOT NULL,
    "idempotencyKey" VARCHAR(128) NOT NULL,
    "requestHash" VARCHAR(64) NOT NULL,
    "status" VARCHAR(20) NOT NULL,
    "responseJson" JSONB,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "reservation_idempotency_keys_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "reservation_idempotency_keys_createdAt_idx" ON "reservation_idempotency_keys"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "reservation_idempotency_keys_tenantId_endpoint_idempotencyK_key" ON "reservation_idempotency_keys"("tenantId", "endpoint", "idempotencyKey");
