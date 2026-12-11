BEGIN;

-- The existing primary key guarantees these scoped receipt tuples are unique.
CREATE UNIQUE INDEX "ota_webhook_events_scoped_receipt_key"
  ON "ota_webhook_events" ("tenantId", "propertyId", "accountId", "id");

CREATE TABLE "ota_webhook_payloads" (
  "tenantId" UUID NOT NULL,
  "propertyId" UUID NOT NULL,
  "accountId" UUID NOT NULL,
  "eventId" UUID NOT NULL,
  "ciphertext" BYTEA NOT NULL,
  "nonce" BYTEA NOT NULL,
  "authTag" BYTEA NOT NULL,
  "keyVersion" INTEGER NOT NULL,
  "schemaVersion" INTEGER NOT NULL,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expiresAt" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "ota_webhook_payloads_pkey" PRIMARY KEY ("tenantId", "propertyId", "accountId", "eventId"),
  CONSTRAINT "ota_webhook_payloads_scoped_receipt_fkey"
    FOREIGN KEY ("tenantId", "propertyId", "accountId", "eventId")
    REFERENCES "ota_webhook_events" ("tenantId", "propertyId", "accountId", "id")
    ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT "ota_webhook_payloads_envelope_shape_chk" CHECK (
    octet_length("ciphertext") BETWEEN 1 AND 262144 AND octet_length("nonce") = 12
    AND octet_length("authTag") = 16 AND "keyVersion" > 0 AND "schemaVersion" > 0
  ),
  CONSTRAINT "ota_webhook_payloads_expiry_chk" CHECK (
    "expiresAt" > "createdAt" AND "expiresAt" <= "createdAt" + INTERVAL '720 hours'
  )
);

CREATE INDEX "ota_webhook_payloads_expiresAt_idx" ON "ota_webhook_payloads" ("expiresAt");

COMMIT;

