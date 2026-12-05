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

**Implemented in Phase 8E** (`apps/api/src/ota/adapters/testing/`, excluded from the production build):

- `MockOtaAdapter`: a `TEST_ONLY` adapter with scriptable outcomes (success, partial rejection, each error category, unexpected throws). Its results are simulated and must never be reported as real provider responses; the registry refuses it outside tests and it cannot change account health.
- `GuardedHttpTransport` is tested with in-memory connectors only: guard-owned deadline, caller abort, manual redirects, streamed size cap and configuration validation.
- `describeAdapterContract`: a contract suite every adapter must pass — registry-valid descriptor, declared capabilities equal implemented ones, `NOT_IMPLEMENTED` adapters expose nothing, all network access through the injected transport to allowlisted hosts, classified errors and no credential leakage. It runs against all six provider placeholders and the mock.
- `phase8e-ota-adapter-framework.e2e-spec.ts` exercises the credential boundary, mapping resolver and sync recorder against real PostgreSQL with the mock adapter, asserting tenant/property isolation, suspended-tenant and inactive-property refusal, active-job idempotency (duplicates only while QUEUED/RUNNING, repeats after terminal outcomes, concurrent identical requests), retry/dead-letter transitions, redacted history, untouched account health and zero outbound (non-loopback) HTTP requests.

Provider-specific mapper tests with recorded fixtures will only be added from authorized provider or connectivity-partner sandboxes.

