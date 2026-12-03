# MINT – Centralized Inventory Engine

## 1. Purpose

The Centralized Inventory Engine is the single source of truth for room availability across all connected OTAs. Its primary invariant is **preventing overselling** under concurrent bookings and manual updates.

---

## 2. Core Data Model (`inventory_days`)

For every `(tenantId, propertyId, roomTypeId, date)`:
- `totalAllotment`: Sellable physical rooms allocated for distribution (defaults to `RoomType.totalPhysicalRooms`).
- `bookedCount`: Active confirmed rooms booked for that date.
- `availableCount`: Derived/stored invariant `Math.max(0, totalAllotment - bookedCount)` (if `stopSell == true`, effective availability pushed to OTAs is `0`).
- `stopSell`: Boolean override that closes availability on OTAs without losing `totalAllotment` or `bookedCount`.
- `version`: Integer for optimistic concurrency control.

---

## 3. Transactional Integrity & Concurrency Control

All inventory mutations execute inside a PostgreSQL transaction (`prisma.$transaction`):

1. **Reservation Deduction**:
   - Acquires row-level lock (`SELECT ... FOR UPDATE`) on `inventory_days` rows for `[checkInDate, checkOutDate)` ordered deterministically by `(roomTypeId, date)` to prevent deadlocks.
   - Increments `bookedCount += quantity` and recalculates `availableCount = Math.max(0, totalAllotment - bookedCount)`.
   - If `bookedCount > totalAllotment` (overbooking edge case from near-simultaneous OTA bookings), the transaction still records the reservation, clamps `availableCount` to `0`, flags an **Overbooking Alert Notification**, and immediately pushes `0` availability to all OTAs.
2. **Cancellation Restoration**:
   - Locks `inventory_days` rows, decrements `bookedCount = Math.max(0, bookedCount - quantity)`, recalculates `availableCount`, and triggers outbound OTA sync.
3. **Manual Bulk Update**:
   - Validates `totalAllotment >= 0` and `totalAllotment <= RoomType.totalPhysicalRooms` (unless explicitly permitted).
   - Updates `totalAllotment` / `stopSell`, recalculates `availableCount`, and enqueues `ota-inventory-sync`.

---

## 4. Outbound Sync Fan-Out

Whenever `availableCount` or `stopSell` changes for a `(propertyId, roomTypeId, dateRange)`:
- The engine looks up all active `OtaRoomMapping` records for that `roomTypeId`.
- Enqueues one BullMQ `ota-inventory-sync` job per mapped `OtaConnection` with coalescing/deduplication so rapid edits batch cleanly.

