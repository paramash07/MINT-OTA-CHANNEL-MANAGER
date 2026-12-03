# MINT – Reservation Engine

## 1. Purpose

The Reservation Engine ingests bookings, modifications, and cancellations from connected OTAs (via webhooks or scheduled polling), normalizes them into MINT's canonical schema, updates centralized inventory atomically, and distributes updated availability to all other OTAs.

---

## 2. Ingestion Channels

1. **Webhook Push (Preferred)**: `POST /api/v1/webhooks/ota/:channel` verifies the channel signature, persists the raw event payload, and enqueues an ingestion job for fast `200 OK` acknowledgment.
2. **Scheduled Polling (Fallback / Reconciliation)**: BullMQ repeatable job runs every N minutes per active `OtaConnection` to pull recent reservations and catch any missed webhooks.

---

## 3. Idempotent Event Processing & Direct Creation *(Phase 7C)*

- **`externalEventId` / `payloadHash`**: Checked against `reservation_events` (`@@unique([tenantId, source, externalEventId])`) inside the database transaction.
- **Claim-First Idempotency (Implemented in Phase 7C)**: `POST /properties/:propertyId/reservations` claims `(tenantId, endpoint, idempotencyKey)` via `INSERT ... ON CONFLICT DO NOTHING` + `SELECT ... FOR UPDATE` on `reservation_idempotency_keys`, stores a SHA-256 `requestHash` (no raw PII), replays the cached response on matching payload, returns `409 Conflict` on payload mismatch, and automatically rolls back the claim if the booking fails.
- **Inventory & Pricing Coupling (Phase 7B–7D)**:
  - Creation (`createReservation`) resolves nightly rates from active `RateDay` (fallback `RoomType.defaultBaseRate` when no `RateDay` exists and `defaultBaseRate > 0`) using `Prisma.Decimal` arithmetic and calls `InventoryService.allocateInventoryInTx(tx, ...)`.
  - Modification (`modifyReservation`) locks the `Reservation` (`FOR UPDATE`), verifies `expectedVersion`, preserves unchanged `(roomTypeId, ratePlanId, date)` nightly rates while pricing new/changed nights from `RateDay`/`defaultBaseRate`, and applies net inventory deltas via `InventoryService.applyReservationNetDeltaInTx(tx, oldAllocations, newAllocations)` (guest-only edits touch zero inventory rows).
  - Cancellation (`cancelReservation`) locks the `Reservation`, verifies `expectedVersion` and non-cancelled status, restores inventory via `InventoryService.releaseInventoryInTx(tx, ...)`, and records `RESERVATION_CANCELLED` in `audit_logs` (zero PII).

---

## 4. Reservation Lifecycle & Inventory Impact

| Event Type | Engine Action | Inventory Impact |
| :--- | :--- | :--- |
| **`NEW`** | Create `Reservation` (`CONFIRMED`) + `ReservationRoom` rows. Map external room/rate IDs to internal IDs. | Deduct `quantity` across `[checkInDate, checkOutDate)` |
| **`MODIFY`** | Compare old vs. new dates, room types, and quantities. Update `Reservation`. | Compute net delta per `(roomTypeId, date)` and apply atomically |
| **`CANCEL`** | Transition `Reservation.status` to `CANCELLED`, set `cancelledAt`. | Restore `quantity` across `[checkInDate, checkOutDate)` |

> **Unmapped Room Fallback**: If an OTA reservation references an unmapped external room ID, the reservation is still saved in an `UNMAPPED_ATTENTION_REQUIRED` state and an urgent notification is sent to the Property Manager so no booking is silently dropped.

---

## 5. Cross-Channel Availability Sync

After a reservation transaction commits, the Reservation Engine triggers `ota-inventory-sync` for all mapped OTAs on the affected `(roomTypeId, dateRange)` so remaining channels immediately reflect the reduced (or restored) inventory.

