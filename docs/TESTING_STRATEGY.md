# MINT – Testing Strategy

## 1. Testing Pyramid

1. **Unit Tests (Jest / Vitest)**
   - Inventory math (`availableCount`, `stopSell`, overbooking clamping).
   - Derived rate calculations (`PERCENT` / `FIXED` adjustments, floor/ceiling guardrails).
   - Pricing recommendation scoring & reason generation.
   - OTA adapter payload mappers (canonical <-> OTA XML/JSON) using recorded fixture payloads.
2. **Integration Tests (Real PostgreSQL + Redis)**
   - **Concurrency / Oversell Prevention**: Simulate 20 parallel reservation deductions on the same `(roomTypeId, date)` and verify zero negative/corrupted counts.
   - **Idempotency**: Replay identical webhook/poll events and verify `bookedCount` is deducted exactly once.
   - **Tenant Isolation & RBAC**: Verify Tenant A's JWT cannot read/modify Tenant B's properties, inventory, or recommendations; verify `STAFF` cannot approve pricing.
   - **Pricing Approval Gate**: Verify `PENDING` or `REJECTED` recommendations never enqueue `ota-rate-sync` jobs.
3. **End-to-End (E2E) Tests (Playwright + Supertest)**
   - Hotel registration -> Property & Room setup -> Rate Plan -> Pricing Recommendation -> Manager Bulk Approval -> SyncLog verification.
   - Responsive UI smoke tests on desktop and mobile viewports.

---

## 2. OTA Sandbox & Mock Testing

Because live OTA certification requires partner agreements, `tests/` will include deterministic **OTA Mock Servers** simulating Booking.com, MakeMyTrip, Goibibo, Agoda, Expedia, and Airbnb responses (success, rate-limit `429`, auth error `401`, malformed payload `400`, and webhook delivery).

