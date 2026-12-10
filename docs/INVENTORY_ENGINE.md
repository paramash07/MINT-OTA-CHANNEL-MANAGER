# MINT – Centralized Inventory Engine

## 1. Purpose

The Centralized Inventory Engine is the single source of truth for room availability across all connected OTAs. Its primary invariant is **preventing overselling** under concurrent bookings and manual updates.

---

## 2. Core Data Model (`inventory_days`) *(Implemented in Phase 5)*

For every `(tenantId, propertyId, roomTypeId, inventoryDate)`:
- **Physical room count** (`RoomType.totalPhysicalRooms`): The physical capacity of the room category.
- **Total rooms** (`totalRooms`): Sellable allotment configured for that date (defaults to `RoomType.totalPhysicalRooms`).
- **Blocked rooms** (`blockedRooms`): Rooms held/blocked manually (e.g., maintenance or owner hold).
- **Reserved rooms** (`reservedRooms`): Rooms allocated to confirmed reservations (`0` in Phase 5; reserved for Phase 7).
- **Available rooms** (`availableRooms`): Strictly enforced invariant `totalRooms - blockedRooms - reservedRooms` (`>= 0` and `<= totalRooms`).
- `stopSell`, `minimumStay`, `maximumStay`, and `version` (optimistic counter).

PostgreSQL `CHECK` constraints (`chk_inventory_non_negative`, `chk_inventory_available_le_total`, `chk_inventory_balance`, `chk_inventory_stay_bounds`) enforce these invariants at the database layer.

---

## 3. Transactional Integrity, Idempotency & Concurrency Control

All inventory mutations execute inside `prisma.$transaction`:
1. Missing `inventory_days` rows are initialized with `INSERT ... ON CONFLICT DO NOTHING`.
2. Target rows are locked deterministically in ascending `inventoryDate` order using `SELECT ... FOR UPDATE`.
3. `InventoryIdempotencyKey` (`inventory_idempotency_keys`) deduplicates retryable requests carrying an `idempotency-key` header.
4. **Cross-OTA Last-Room Oversell Risk**: Local PostgreSQL `FOR UPDATE` locking prevents lost updates and over-allocation inside MINT, but it **cannot by itself prevent overselling across independent external OTA platforms** when two OTAs accept a last-room booking simultaneously before availability updates propagate. Cross-channel sync fan-out (Phase 8) and overbooking alerts (Phase 7) mitigate this window.

---

## 4. Transaction-Participating Reservation Allocation & Release *(Implemented in Phase 7B)*

`InventoryService` exports two caller-transaction methods for `ReservationsService`:
- `allocateInventoryInTx(tx: Prisma.TransactionClient, allocations: InventoryStayAllocation[]): Promise<void>`
- `releaseInventoryInTx(tx: Prisma.TransactionClient, allocations: InventoryStayAllocation[]): Promise<void>`

**Stay-Date Semantics**: `checkInDate` inclusive, `checkOutDate` exclusive (`[checkInDate, checkOutDate)`).

**Deterministic Deadlock-Free Locking**:
1. Expand all requested stays into `(tenantId, propertyId, roomTypeId, inventoryDate)` pairs.
2. Deduplicate and aggregate matching `(roomTypeId, inventoryDate)` quantities.
3. Sort all pairs by `roomTypeId ASC, inventoryDate ASC`.
4. Verify `RoomType` ownership and initialize missing dates via `INSERT ... ON CONFLICT DO NOTHING`.
5. Lock all required rows in one parameterized `SELECT ... FOR UPDATE` query ordered by `"roomTypeId" ASC, "inventoryDate" ASC`.
6. Validate all rows (`availableRooms >= quantity` for allocate; `reservedRooms >= quantity` and `availableRooms + quantity <= totalRooms - blockedRooms` for release) before mutating any row.

**Idempotency Finding**: `InventoryService.executeWithIdempotency` currently performs `findUnique` then `create` inside `ReadCommitted`, which can raise `P2002` under simultaneous identical `idempotency-key` requests. Phase 7C reservation operations should claim the idempotency/event key first (or catch `P2002` and replay/reject cleanly).

---

## OTA staff reservation inventory (Phase 8G.2)

OTA-originated staff modifications reconcile demand per room type and night. After locking all affected room nights, the service compares each reserved count with DIRECT room quantities plus ACTIVE OTA allocation quantities. This covers newly initialized destination nights and existing nights. Each room-bearing OTA reservation must have an ACTIVE episode matching its demand on every affected night, including nights with zero allocated rooms. Calendar blocks remain in the separate blocked count. A missing or inconsistent record returns HTTP 409 with `error: OTA_ALLOCATION_INCONSISTENT`. All writes roll back with the transaction.

The check compares each episode with its reservation demand and compares their allocated quantities with the day total. Structurally valid allocation errors that offset each other can satisfy both checks. Detecting those errors would require an independently recorded, per-reservation history of inventory holds that a future reconciliation process can compare against the allocation ledger.

For a changed combination, the allocated quantity is the lesser of the new demand and the sum of the prior hold and current availability. The shortfall remains in the allocation ledger. The engine applies only the net held-quantity change to reserved and available counts. Unchanged demand retains its allocation episode. Cancellation sets demand to zero and releases only the quantity held in the ACTIVE episode. The reservation's `hasOverbooking` flag reflects the remaining ACTIVE shortfalls.

The write sequence is property authorization, idempotency claim or replay, the reservation row lock and `expectedVersion` check, then inventory day locks ordered by room type ID and date. Only new inventory combinations can initialize missing days. Inventory adjustments, allocation episode transitions, the reservation change, its audit and processed reservation event, and the cached response all share one transaction. Staff event IDs use the `staff:<reservationId>:<version>` format.

The Phase 8G.2 migration creates and verifies the partial unique index `reservation_inventory_allocations_active_key` on `(reservationId, roomTypeId, inventoryDate) WHERE status = 'ACTIVE'` before dropping the Phase 8G.1 all-status index. Prisma cannot express the partial-index predicate in this project's schema. PostgreSQL enforces the rule and permits multiple RELEASED episodes for each combination.

---

## 4. Outbound Sync Fan-Out

Whenever `availableCount` or `stopSell` changes for a `(propertyId, roomTypeId, dateRange)`:
- The engine looks up all active `OtaRoomMapping` records for that `roomTypeId`.
- Enqueues one BullMQ `ota-inventory-sync` job per mapped `OtaConnection` with coalescing/deduplication so rapid edits batch cleanly.

