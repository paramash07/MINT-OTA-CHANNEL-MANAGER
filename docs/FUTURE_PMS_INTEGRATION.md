# MINT – Future PMS Integration Architecture (Phase 2)

## 1. Separation Principle

MINT Phase 1 (**OTA Channel Manager & Revenue Management**) is intentionally decoupled from Phase 2 (**Hotel PMS**: front desk, check-in/check-out, housekeeping, guest folios). Phase 1 operates as a standalone, authoritative **Distribution & Revenue Hub**.

---

## 2. Integration Boundary

When Phase 2 PMS is introduced, it will integrate with Phase 1 as an **authenticated external system** (or modular internal service) via versioned REST APIs and signed Webhooks—never by sharing mutable database tables directly.

```text
+-----------------------------------+       REST + Signed Webhooks       +-----------------------------------+
|      MINT Phase 1                 | <================================> |      MINT Phase 2                 |
|  OTA Channel Manager & Revenue    |                                    |  Hotel PMS (Future Product)       |
|  - Centralized Inventory          |  1. Push OTA Reservations -> PMS   |  - Front Desk / Check-in / Out    |
|  - Rate Plans & Approvals         |  2. Push Walk-in / Direct Holds    |  - Housekeeping                   |
|  - OTA Adapters                   |  3. Sync Room Block / Maintenance  |  - Guest Folios & Billing         |
+-----------------------------------+                                    +-----------------------------------+
```

---

## 3. Planned Phase 2 Integration Contracts

1. **Outbound to PMS (Webhooks / Events from Phase 1)**:
   - `reservation.created`, `reservation.modified`, `reservation.cancelled`: Delivers canonical booking data so the PMS can create/update guest stays.
   - `rate.approved`: Notifies the PMS of newly approved BAR/rate plan prices for direct/walk-in quoting.
2. **Inbound from PMS (Authenticated REST API to Phase 1)**:
   - `POST /api/v1/pms/inventory-adjustments`: Deducts or restores `inventory_days` when walk-in/phone bookings or out-of-order (OOO) maintenance blocks occur in the PMS, automatically triggering OTA availability sync.
   - `POST /api/v1/pms/reservations/direct`: Records direct PMS bookings in MINT for unified occupancy/pickup signals in the Revenue Management engine.

---

## 4. Zero-Refactor Guarantee

Because `reservations.channel` already supports `DIRECT`, `inventory_days` already separates `totalAllotment` from `bookedCount`, and `rate_days` is independent of folio billing, Phase 2 can be connected without altering Phase 1's core schema or OTA adapters.

