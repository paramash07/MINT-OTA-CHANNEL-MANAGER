-- Phase 8G.2: Keep released allocation episodes and enforce uniqueness for ACTIVE rows.
BEGIN;

CREATE UNIQUE INDEX "reservation_inventory_allocations_active_key"
  ON "reservation_inventory_allocations" ("reservationId", "roomTypeId", "inventoryDate")
  WHERE "status" = 'ACTIVE';

-- Verify PostgreSQL built a valid, ready partial unique index on the expected table.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_index
    WHERE indexrelid = '"reservation_inventory_allocations_active_key"'::regclass
      AND indrelid = '"reservation_inventory_allocations"'::regclass
      AND indisunique AND indisvalid AND indisready AND indnkeyatts = 3
      AND pg_get_indexdef(indexrelid, 1, false) = '"reservationId"'
      AND pg_get_indexdef(indexrelid, 2, false) = '"roomTypeId"'
      AND pg_get_indexdef(indexrelid, 3, false) = '"inventoryDate"'
      AND pg_get_expr(indpred, indrelid) = $predicate$(status = 'ACTIVE'::"ReservationAllocationStatus")$predicate$
  ) THEN
    RAISE EXCEPTION 'ACTIVE allocation uniqueness index is missing or invalid';
  END IF;
END $$;

-- The Phase 8G.1 index name is truncated to 63 bytes by PostgreSQL.
DROP INDEX "reservation_inventory_allocations_reservationId_roomTypeId_inve";

COMMIT;
