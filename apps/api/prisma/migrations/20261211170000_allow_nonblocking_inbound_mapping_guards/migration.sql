BEGIN;

CREATE FUNCTION "lock_ota_inbound_mapping_keys"(keys jsonb, wait_for_lock boolean) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  lock_id bigint;
BEGIN
  FOR lock_id IN
    SELECT DISTINCT hashtextextended(
      jsonb_build_array('mint:ota-inbound-mapping:v1', k."tenantId", k."propertyId", k."accountId", k.kind, k."externalId")::text, 0)
    FROM jsonb_to_recordset(keys) AS k("tenantId" uuid, "propertyId" uuid, "accountId" uuid, kind text, "externalId" text)
    ORDER BY 1
  LOOP
    IF wait_for_lock THEN
      PERFORM pg_advisory_xact_lock(lock_id);
    ELSIF NOT pg_try_advisory_xact_lock(lock_id) THEN
      RAISE EXCEPTION USING ERRCODE = '55P03', MESSAGE = 'OTA inbound mapping identity is locked';
    END IF;
  END LOOP;
END;
$$;

-- The statement body binds the overload in this migration's schema at creation.
-- Existing DML triggers continue to wait and use exactly the same keys as ingress.
CREATE OR REPLACE FUNCTION "lock_ota_inbound_mapping_keys"(keys jsonb) RETURNS void
LANGUAGE sql SET search_path = pg_catalog, pg_temp
BEGIN ATOMIC
  SELECT "lock_ota_inbound_mapping_keys"(keys, true);
END;

COMMIT;
