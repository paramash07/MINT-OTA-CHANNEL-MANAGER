# AGENTS.md – Project Engineering Rules & Constraints

This document defines mandatory rules for all developers and AI coding agents working on **MINT – OTA Channel Manager & Revenue Management System**.

---

## 1. Architectural Constraints

1. **Phase 1 Boundary (Strict)**:
   - Build ONLY the **OTA Channel Manager** and **Revenue Management** modules.
   - **DO NOT** implement Hotel PMS features (front desk, check-in, check-out, housekeeping, folios, or hotel guest billing).
   - Keep all domain models and APIs decoupled from PMS assumptions so Phase 2 can integrate via documented REST/Webhook contracts (`docs/FUTURE_PMS_INTEGRATION.md`).
2. **Monorepo Boundaries**:
   - `apps/web`: Next.js + TypeScript + Tailwind CSS + shadcn/ui. No direct database access, no OTA credentials, no business-critical pricing math.
   - `apps/api`: NestJS + TypeScript + Prisma + BullMQ. Owns all business logic, tenant isolation, OTA adapters, and database transactions.
   - `packages/shared`: Pure TypeScript interfaces, enums, validation schemas, and shared constants. Zero framework-specific side effects.
3. **OTA Adapter Isolation**:
   - Each OTA (Booking.com, MakeMyTrip, Goibibo, Agoda, Expedia, Airbnb) MUST have an independent adapter implementing a common `OtaChannelAdapter` interface.
   - Never fabricate live OTA API capabilities, endpoints, or credentials. Use approved OTA APIs or authorized connectivity-provider APIs.
4. **Pricing Approval Gate**:
   - The Revenue Management engine may only create **Draft / Pending** price recommendations.
   - **NEVER** publish unapproved rates to any OTA. Every rate push triggered by a recommendation MUST reference an explicitly approved `PricingRecommendation` record.

---

## 2. Security Requirements

1. **Strict Multi-Tenant Isolation**:
   - Every tenant-scoped table in PostgreSQL MUST carry `tenantId` (and `propertyId` where applicable).
   - Every backend query, mutation, and queue job MUST enforce `tenantId` scoping derived from the authenticated JWT/session context (or verified Master Admin impersonation/audit context)—never trust a `tenantId` solely from an unvalidated request body or query param.
2. **Credential Protection**:
   - Never expose OTA API keys, client secrets, webhook signing secrets, or database/Redis credentials in `apps/web` or any client bundle.
   - Encrypt stored OTA credentials at rest using envelope encryption (AES-256-GCM) with keys managed outside the database.
   - Never commit real secrets or `.env` files to version control.
3. **Authentication & Authorization**:
   - Use short-lived JWT access tokens + secure HTTP-only refresh tokens (or equivalent hardened session mechanism).
   - Enforce Role-Based Access Control (RBAC) on every NestJS controller/route (`MintMasterAdmin`, `TenantOwner`, `PropertyManager`, `RevenueManager`, `Viewer`, etc.).
4. **Transactional Integrity**:
   - All inventory adjustments, allotment deductions, and reservation state transitions MUST execute inside PostgreSQL `prisma.$transaction(...)` blocks with appropriate isolation/locking (`SELECT ... FOR UPDATE` or optimistic version checks) to prevent overselling.
5. **Idempotent OTA Event Processing**:
   - All inbound OTA webhooks/polls and outbound BullMQ sync jobs MUST use idempotency keys (`otaChannel + externalEventId` or deterministic payload hash) to safely handle retries and duplicate deliveries.
6. **Audit Logging**:
   - Record immutable audit logs for authentication events, role changes, OTA credential updates, inventory overrides, reservation modifications, and all pricing recommendation approvals/rejections/edits.

---

## 3. Coding Standards

1. **TypeScript**:
   - `strict: true` enabled across all workspaces. Avoid `any`; use explicit types or `unknown` with runtime validation.
2. **Validation**:
   - Validate all API inputs with `class-validator` / `zod` DTOs at the controller boundary.
3. **Database & Prisma**:
   - All schema changes must go through Prisma migrations (`prisma migrate`). Never manually alter production schemas.
   - Use UTC timestamps (`timestamptz`) for all `createdAt`, `updatedAt`, and sync timestamps; store property local dates (`DATE` / `YYYY-MM-DD`) explicitly for inventory and rate calendars.
4. **Error Handling & Logging**:
   - Use structured JSON logging with correlation IDs (`requestId`, `tenantId`, `propertyId`, `jobId`).
   - Never log PII (guest passport/payment details) or decrypted OTA credentials.
5. **UI/UX**:
   - Follow MINT brand guidelines: Dark green primary (`#0F3D2E` / `#14532D`), clean SaaS layout, accessible `shadcn/ui` components, responsive desktop and mobile views.

---

## 4. Testing Requirements

1. **Unit Tests**: Required for inventory math, rate calculation, pricing recommendation heuristics, and OTA adapter payload mappers.
2. **Integration Tests**: Required for Prisma transactions (concurrency/oversell prevention), tenant isolation guards, and BullMQ job idempotency.
3. **API / E2E Tests**: Required for auth flows, mapping workflows, reservation ingestion, and the pricing approval lifecycle.
4. **No Mocked Security**: Tenant isolation and RBAC tests must run against real NestJS guards and a test PostgreSQL instance.

