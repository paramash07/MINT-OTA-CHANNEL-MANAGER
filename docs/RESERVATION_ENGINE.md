# MINT – Reservation Engine

## 1. Purpose

The Reservation Engine ingests bookings, modifications, and cancellations from connected OTAs (via webhooks or scheduled polling), normalizes them into MINT's canonical schema, updates centralized inventory atomically, and distributes updated availability to all other OTAs.

---

## 2. Ingestion Channels

1. **Webhook Push (Preferred)**: `POST /api/v1/webhooks/ota/:channel` verifies the channel signature, persists the raw event payload, and enqueues an ingestion job for fast `200 OK` acknowledgment.
2. **Scheduled Polling (Fallback / Reconciliation)**: BullMQ repeatable job runs every N minutes per active `OtaConnection` to pull recent reservations and catch any missed webhooks.

---

## 3. Idempotent Event Processing

OTAs frequently retry webhooks or return overlapping windows during polling. MINT guarantees idempotency via:
- **`externalEventId` / `rawPayloadHash`**: Checked against `reservation_events` inside the database transaction.
- If `(tenantId, externalEventId)` already exists, the event is acknowledged as a no-op without mutating inventory.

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

