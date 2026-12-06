# MINT – Implementation Status Tracker

**Last Updated**: 2026-12-06  
**Current Phase**: Phase 8 – OTA Integration Framework (8A, 8B, 8C.1–8C.3, 8D, 8E, 8F Completed)  
**Next Milestone**: Proposed Phase 8G – Webhook and reservation ingestion. Remaining Phase 8 scope: webhook and reservation ingestion (proposed 8G), connection testing and sync-log APIs/UI (proposed 8H), and real provider or connectivity-partner adapters once authorized access exists

---

## 1. Documentation & Control Files

| Item | Status | Notes |
| :--- | :--- | :--- |
| Project Directory Structure | Completed | `apps/`, `packages/`, `infrastructure/`, `docs/`, `tests/`, `scripts/` |
| Project Control Files | Completed | `README.md`, `AGENTS.md`, `.gitignore`, `.env.example`, `docker-compose.yml` |
| Architecture & Spec Docs (15 files) | Completed | All 15 required documents authored in `docs/` |

---

## 2. Roadmap Phase Status

| # | Roadmap Phase | Status | Notes |
| :--- | :--- | :--- | :--- |
| 1 | Architecture and planning | Completed | Structure and 15+ docs created |
| 2 | Project foundation | Completed | Monorepo, Next.js, NestJS, Swagger, PostgreSQL 16, Redis 7, initial migration applied, Jest standardized |
| 3 | Authentication and multi-tenancy | Completed | Argon2id (`hash-wasm`), JWT + HTTP-only refresh rotation with reuse detection, RBAC (`JwtAuthGuard`, `RolesGuard`, `TenantContextGuard`), Master Admin bootstrap, `AuditLog`, login/register UI, 9/9 E2E security tests passing |
| 4 | Hotel and property management | Completed | Hotel onboarding with 14-day Starter trial, multi-property CRUD with pagination/filtering, room type CRUD with duplicate-code & occupancy validation, provider-independent `SubscriptionPlan` & `TenantSubscription`, frontend pages, 13/13 E2E tests passing |
| 5 | Room and inventory management | Completed | Migration `20261203071733_add_inventory_engine` (`InventoryDay`, `InventoryIdempotencyKey`, 4 PostgreSQL `CHECK` constraints); `SELECT ... FOR UPDATE` row locking; daily/bulk/adjust/block/stop-sell/history endpoints; `/inventory` calendar UI; 18/18 API E2E + 12/12 unit tests passing |
| 6 | Rate management | Completed | Migration `20261203073116_add_rate_management` (`RatePlan`, `RateDay`, `RateAuditLog`, `RateIdempotencyKey`, 4 PostgreSQL `CHECK` constraints); `FOR UPDATE` + `expectedVersion` optimistic concurrency; `/rates` calendar UI; unit & E2E tests passing |
| 7 | Reservation engine | Completed (Phase 7A–7E Complete) | **7A**: Schema + RBAC + PII redaction. **7B**: `allocateInventoryInTx`, `releaseInventoryInTx`, `applyReservationNetDeltaInTx`. **7C**: `POST /reservations` (`DIRECT`), decimal pricing, claim-first idempotency. **7D**: `GET` list/detail/history, `PATCH` modify (net-delta inventory + preserved snapshot pricing + `expectedVersion`), `POST .../cancel` (inventory release + double-cancel guard), E2E tests (A–T) passing. **7E**: `/reservations` list/filter/sort/pagination UI, `/reservations/[id]` detail page, create/modify/cancel dialogs with `expectedVersion` & retry-safe idempotency keys, RBAC gating, and Jest unit tests |
| 8A | OTA database and architecture foundation | Completed | Provider catalog, tenant channel accounts, property/room/rate mappings, sync job/history and webhook event schemas; no adapters, credentials, queues or webhooks implemented |
| 8B | Secure OTA account and credentials foundation | Completed | AES-256-GCM credential storage, key versions/rotation, tenant-scoped OTA account APIs and audit logging; BullMQ workers, provider adapters and webhooks remain pending |
| 8C.1 | OTA property mapping APIs | Completed | `ota_mappings:read`/`write` permissions, property-mapping list/get/upsert/activate/deactivate APIs, tenant-scoped duplicate prevention, audit logging; migration `20261204100000_add_ota_property_mapping_account_integrity` binds mappings to an account of the same property. Room and rate-plan mapping APIs remain pending (8C.2/8C.3) |
| 8C.2 | OTA room mapping APIs | Completed | Room-mapping list (property/account)/get/upsert/activate/deactivate APIs under `ota_mappings:read`/`write`; tenant/property/account/room-type ownership checks; requires an active room type and `ACTIVE` property mapping to create or reactivate; per-account duplicate prevention backed by unique constraints (concurrency-safe); no hard deletes or silent reactivation; audit logging. Migration `20261204200000_add_ota_room_mapping_account_integrity` binds room mappings to an account of the same property. Rate-plan mapping APIs remain pending (8C.3) |
| 8C.3 | OTA rate-plan mapping APIs | Completed | Rate-plan mapping list (property/account)/get/upsert/activate/deactivate APIs, nested under room mappings and guarded by `ota_mappings:read`/`write` in both controller and service; tenant/property/account/room-type/rate-plan ownership checks; rate-plan applicability (null `roomTypeId` applies to all room types); requires active room type, rate plan, `ACTIVE` property mapping and `ACTIVE` room mapping to create or reactivate; per-account duplicate prevention (inactive mappings keep their identifiers) backed by unique constraints, so races resolve to 409; read-only `syncReadiness` blockers; no cascading status changes; audit logging. Migration `20261204210000_add_ota_rate_plan_mapping_integrity` binds mappings to an account of the same property and to an existing room mapping. Derived rate rules and tax/meal-plan flags are future scope |
| 8D | OTA channel management & mapping UI | Completed | Frontend-only `/channels` UI over the existing 8B/8C APIs (no backend, schema or migration changes): provider catalog, per-property accounts, account creation, write-only credential entry/replacement (generic key/value fields, never displayed, stored only in component memory), encryption rotation, enable/disable/disconnect with confirmations, property/room/rate-plan mapping management and backend `syncReadiness` blockers. `CONNECTED` is shown as "Account enabled" with "Connection not verified" / "Synchronization not started"; no simulated health or sync data. Separate `ota_accounts:*` and `ota_mappings:*` gating; 401/403/404/409/400 handling that keeps form input. Tests: `@mint/web` 39/39 (32 new), `@mint/api` unit 149/149, `@mint/shared` 7/7; workspace typecheck, lint and build pass. No adapters, queues, webhooks, connection testing or synchronization |
| 8E | OTA provider adapter framework (proposed subphase) | Completed (framework only) | Backend-only framework, no live OTA calls, endpoints, queues, workers, webhooks or migrations: capability-based `OtaChannelAdapter` contract with versioned descriptors and hybrid routes (`DIRECT` / `CONNECTIVITY_PARTNER`); validating registry that refuses test-only adapters in production; separate `NOT_IMPLEMENTED` placeholders for Booking.com, Agoda, MakeMyTrip, Goibibo, Expedia and Airbnb (no endpoints, auth methods or capabilities invented); normalized availability/rate/reservation types; error categories and retry policy (5s/30s/2m/10m/30m, Retry-After, dead-lettering); tenant/property/account-scoped credential access that refuses suspended tenants and inactive properties and returns a redacting `CredentialHandle` (disposal is the caller's responsibility); guarded HTTP transport that enforces the host allowlist, its own deadline, manual redirects and a streamed response-size cap around a connector, with a no-network default; mapping resolver over existing mappings with shared `computeSyncReadiness` (extracted without behavior change); sync recorder on existing `ota_sync_jobs`/`ota_sync_history` with active-job idempotency and redacted summaries; test-only mock adapter and contract suite excluded from the build. **Pricing approval limitation:** rate preparation only validates a caller-supplied `RatePushIntent`; no stored approval record is verified (Phase 10 does not exist), so this is not an enforced approval gate — real approval verification must be implemented before Phase 8F enables rate synchronization (see `OTA_INTEGRATION_ARCHITECTURE.md` §11, "Mandatory requirements before Phase 8F"). Tests: `@mint/api` unit 277/277 (128 new), API E2E 92/92 across 13 suites (22 new, real PostgreSQL); mock-adapter results are simulated |
| 8F | Outbound sync queue & worker foundation | Completed (Stage A & Stage B; commit `a294c54`) | **Stage A**: Additive migration `20261205100000_add_ota_sync_job_scheduling` (`rangeStart`, `rangeEnd`, `leaseOwner`, `leaseExpiresAt`, `CHECK` constraints, relay/reaper indexes) and `OtaSyncRecorderService` range coalescing, leased claims (`FOR UPDATE` per-account serialization without BullMQ Pro), attempt fencing, cancellation, and expired-lease recovery. **Stage B**: BullMQ/Redis queues (`ota-outbound-sync`, `ota-sync-maintenance`) carrying `{ syncJobId }` only (PostgreSQL remains source of truth; HTTP API independent of Redis); separate NestJS worker process (`ota-worker.ts` / `OtaWorkerModule`) with `OtaSyncRelayService`, `OtaSyncReaperService`, and `OtaSyncProcessorService` (revalidates tenant/property/account/mappings, disposes `CredentialHandle` in `finally`, enforces `nextAttemptAt` retry/recovery, blocks all `RATE` push jobs). **M1/M2 fixes**: Idempotent `upsertJobScheduler` retry recovery if Redis is unavailable at worker startup; `listFairDueJobs` (`DISTINCT ON ("accountId")` + `NOT EXISTS` `RUNNING`) preventing single-account backlog starvation across tenants. All six OTA adapters remain `NOT_IMPLEMENTED`; no real OTA synchronization or rate publishing is available yet. Tests: `@mint/api` unit 305/305 (26 suites), Phase 8F E2E 26/26 (2 suites); build, typecheck, and lint pass |
| 9 | Revenue management | Pending | Pickup/occupancy signals, competitor analysis, recommendation engine |
| 10 | Pricing approval | Pending | Manager review, edit, bulk approve/reject, audit history |
| 11 | Reporting | Pending | Revenue, ADR, RevPAR, channel mix, sync logs |
| 12 | Testing and deployment | Pending | E2E tests, load tests, Docker production hardening |

---

## 3. Core Business Modules (19 Modules)

| # | Module | Status | Blockers / Dependencies |
| :--- | :--- | :--- | :--- |
| 1 | Mint Master Admin | Completed (Phase 3) | Controlled env bootstrap, `/admin/tenants`, `/admin/audit-logs` |
| 2 | Hotel registration | Completed (Phase 3–4) | Atomic tenant + owner + property + Starter trial registration |
| 3 | Multi-tenant management | Completed (Phase 3) | `JwtAuthGuard`, `RolesGuard`, `TenantContextGuard`, strict `tenantId` scoping |
| 4 | Multi-property management | Completed (Phase 4) | Paginated/filtered property CRUD, `UserPropertyAccess`, frontend pages |
| 5 | Room type management | Completed (Phase 4) | Room type CRUD, unique code per property, occupancy bounds, UI |
| 6 | Centralized inventory | Completed (Phase 5) | `InventoryDay`, `FOR UPDATE` locking, idempotency keys, `/inventory` UI |
| 7 | OTA account management | API Complete (Phase 8A–8B) | Account schema (8A), AES-256-GCM credential storage, rotation and account lifecycle APIs (8B) complete; `/channels` management UI complete (Phase 8D); provider connection testing remains pending |
| 8 | OTA room mapping | API Complete (Phase 8C.2) | Mapping schema, secured management APIs and mapping UI (Phase 8D) complete; adapter mapping workflows remain pending |
| 9 | Rate plan mapping | API Complete (Phase 8C.3) | Mapping schema and secured management APIs complete, with read-only `syncReadiness`; mapping UI complete (Phase 8D); OTA publishing, derived rate rules and tax/meal-plan flags remain pending |
| 10 | Rate management | Completed (Phase 6) | `RatePlan`, `RateDay`, `RateAuditLog`, optimistic concurrency, `/rates` calendar UI |
| 11 | Reservation synchronization | In Progress (Phase 7 Direct Lifecycle Complete) | Direct reservation backend & `/reservations` frontend UI complete; Phase 8 OTA webhook ingestion pending |
| 12 | Pricing recommendation engine | Pending | Phase 9 (needs historical/inventory baseline) |
| 13 | Hotel manager pricing approval | Pending | Phase 10 |
| 14 | Competitor rate analysis | Pending | Manual entry for initial release (approved decision) |
| 15 | Revenue reporting | Pending | Phase 11 |
| 16 | User and role management | Completed (Phase 3) | Tenant-scoped user creation, RBAC & `UserPropertyAccess` management |
| 17 | Notifications | Pending | Not delivered in Phase 7; not yet scheduled |
| 18 | Synchronization logs | Foundation Complete (Phase 8E–8F) | Sync job/attempt recorder, BullMQ outbound worker/relay/reaper foundation, leases, and cross-tenant fairness complete; sync-log API/UI pending (proposed 8H); all 6 adapters remain `NOT_IMPLEMENTED` |
| 19 | Subscription management | Foundation Complete (Phase 4) | `SubscriptionPlan` & `TenantSubscription` + plan limit enforcement (Razorpay billing deferred) |

---

## 4. Phase 5 Verification Summary (Centralized Room Inventory)

- **Migration**: `20261203071733_add_inventory_engine` (`inventory_days`, `inventory_idempotency_keys`, `chk_inventory_non_negative`, `chk_inventory_available_le_total`, `chk_inventory_balance`, `chk_inventory_stay_bounds`).
- **API Endpoints** (`/api/v1/properties/:propertyId/inventory`): `GET /`, `PUT /day`, `PUT /bulk`, `POST /adjust`, `POST /block`, `PATCH /stop-sell`, `GET /history`.
- **Concurrency & Security Safeguards**: `prisma.$transaction` with deterministic `ORDER BY "inventoryDate" ASC FOR UPDATE` row locking, `InventoryIdempotencyKey` deduplication, `INVENTORY_READ`/`INVENTORY_WRITE` RBAC, `TenantContextGuard`, `UserPropertyAccess` enforcement, and `AuditLog` tracking.
- **Test Results**: `@mint/shared` 4/4, `@mint/api` unit 6/6, `@mint/web` 2/2, `@mint/api` E2E 18/18 (`app`, `security`, `phase4`, `phase5-inventory`).
