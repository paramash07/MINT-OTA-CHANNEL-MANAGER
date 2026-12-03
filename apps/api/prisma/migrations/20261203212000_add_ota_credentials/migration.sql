-- Phase 8B: encrypted OTA credential metadata.
-- Credential plaintext and provider secrets are never stored in these columns.
ALTER TABLE "ota_channel_accounts"
  ADD COLUMN "encryptedCredentials" TEXT,
  ADD COLUMN "credentialNonce" VARCHAR(32),
  ADD COLUMN "credentialAuthTag" VARCHAR(32),
  ADD COLUMN "credentialKeyVersion" INTEGER,
  ADD COLUMN "credentialsUpdatedAt" TIMESTAMPTZ(6),
  ADD COLUMN "credentialsRevokedAt" TIMESTAMPTZ(6);

ALTER TABLE "ota_channel_accounts"
  ADD CONSTRAINT "chk_ota_credential_key_version"
    CHECK ("credentialKeyVersion" IS NULL OR "credentialKeyVersion" >= 1),
  ADD CONSTRAINT "chk_ota_credential_state"
    CHECK (
      (
        "encryptedCredentials" IS NULL
        AND "credentialNonce" IS NULL
        AND "credentialAuthTag" IS NULL
        AND "credentialKeyVersion" IS NULL
      )
      OR
      (
        "encryptedCredentials" IS NOT NULL
        AND "credentialNonce" IS NOT NULL
        AND "credentialAuthTag" IS NOT NULL
        AND "credentialKeyVersion" IS NOT NULL
      )
    );
