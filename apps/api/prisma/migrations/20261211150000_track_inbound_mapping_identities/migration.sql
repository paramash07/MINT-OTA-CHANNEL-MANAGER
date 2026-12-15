BEGIN;

-- No FK to the mapping or account: deletion must retain the old scoped identity.
CREATE TABLE "ota_inbound_mapping_revisions" (
  "tenantId" UUID NOT NULL,
  "propertyId" UUID NOT NULL,
  "accountId" UUID NOT NULL,
  "kind" VARCHAR(9) NOT NULL CHECK ("kind" IN ('ROOM', 'RATE_PLAN')),
  "externalId" VARCHAR(150) NOT NULL,
  "revision" BIGINT NOT NULL CHECK ("revision" > 0),
  PRIMARY KEY ("tenantId", "propertyId", "accountId", "kind", "externalId")
);

-- Use the same ordered transaction locks for a writer and an ingress reader.
-- Hash collisions can serialize unrelated keys, but never merge their revisions.
CREATE FUNCTION "lock_ota_inbound_mapping_keys"(keys jsonb) RETURNS void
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
    PERFORM pg_advisory_xact_lock(lock_id);
  END LOOP;
END;
$$;

CREATE FUNCTION "bump_ota_inbound_mapping_revision"() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  keys jsonb := '[]'::jsonb;
  old_key jsonb;
  new_key jsonb;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    old_key := jsonb_build_object(
      'tenantId', OLD."tenantId", 'propertyId', OLD."propertyId", 'accountId', OLD."accountId",
      'kind', TG_ARGV[0], 'externalId', to_jsonb(OLD) ->> TG_ARGV[1]);
    keys := keys || jsonb_build_array(old_key);
  END IF;
  IF TG_OP <> 'DELETE' THEN
    new_key := jsonb_build_object(
      'tenantId', NEW."tenantId", 'propertyId', NEW."propertyId", 'accountId', NEW."accountId",
      'kind', TG_ARGV[0], 'externalId', to_jsonb(NEW) ->> TG_ARGV[1]);
    IF old_key IS DISTINCT FROM new_key THEN
      keys := keys || jsonb_build_array(new_key);
    END IF;
  END IF;

  EXECUTE format('SELECT %I.lock_ota_inbound_mapping_keys($1)', TG_TABLE_SCHEMA) USING keys;
  EXECUTE format(
    'INSERT INTO %I.ota_inbound_mapping_revisions AS ledger
       ("tenantId", "propertyId", "accountId", "kind", "externalId", "revision")
     SELECT k."tenantId", k."propertyId", k."accountId", k.kind, k."externalId", 1
     FROM jsonb_to_recordset($1) AS k("tenantId" uuid, "propertyId" uuid, "accountId" uuid, kind text, "externalId" text)
     ON CONFLICT ("tenantId", "propertyId", "accountId", "kind", "externalId")
     DO UPDATE SET "revision" = ledger."revision" + 1',
    TG_TABLE_SCHEMA) USING keys;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION "bump_ota_inbound_mapping_revision"() FROM PUBLIC;

CREATE TRIGGER "bump_ota_inbound_room_mapping_revision" AFTER INSERT OR UPDATE OR DELETE ON "ota_room_mappings"
  FOR EACH ROW EXECUTE FUNCTION "bump_ota_inbound_mapping_revision"('ROOM', 'externalRoomId');
CREATE TRIGGER "bump_ota_inbound_rate_mapping_revision" AFTER INSERT OR UPDATE OR DELETE ON "ota_rate_plan_mappings"
  FOR EACH ROW EXECUTE FUNCTION "bump_ota_inbound_mapping_revision"('RATE_PLAN', 'externalRatePlanId');

-- The trigger DDL holds write-conflicting locks through the seed and commit.
INSERT INTO "ota_inbound_mapping_revisions" ("tenantId", "propertyId", "accountId", "kind", "externalId", "revision")
SELECT "tenantId", "propertyId", "accountId", 'ROOM', "externalRoomId", 1 FROM "ota_room_mappings"
UNION ALL
SELECT "tenantId", "propertyId", "accountId", 'RATE_PLAN', "externalRatePlanId", 1 FROM "ota_rate_plan_mappings";

REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON "ota_inbound_mapping_revisions" FROM PUBLIC;

COMMIT;
