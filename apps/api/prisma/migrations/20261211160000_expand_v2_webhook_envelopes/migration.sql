BEGIN;

-- V2 adds at most 41 bytes of normalization and 84,464 bytes of provenance
-- and JSON framing to a 262,144-byte ingress body. GCM adds no ciphertext bytes.
ALTER TABLE "ota_webhook_payloads"
  DROP CONSTRAINT "ota_webhook_payloads_envelope_shape_chk",
  ADD CONSTRAINT "ota_webhook_payloads_envelope_shape_chk" CHECK (
    octet_length("ciphertext") BETWEEN 1 AND CASE WHEN "schemaVersion" = 2 THEN 346649 ELSE 262144 END
    AND octet_length("nonce") = 12 AND octet_length("authTag") = 16
    AND "keyVersion" > 0 AND "schemaVersion" > 0
  );

COMMIT;
