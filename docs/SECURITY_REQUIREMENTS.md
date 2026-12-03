# MINT – Security Requirements

## 1. Multi-Tenant Isolation

- **Backend Enforcement**: `JwtAuthGuard` and `RolesGuard` are registered globally (`APP_GUARD`); every endpoint requires authentication unless explicitly marked `@Public()`. Tenant-scoped controllers apply `TenantContextGuard`, which rejects unauthenticated, tenantless, or `MINT_MASTER_ADMIN` requests on hotel endpoints.
- **Database Scoping**: Every tenant-scoped Prisma query and mutation scopes by `tenant.tenantId` derived from the verified JWT + database user record—never from a client-supplied `tenantId`.
- **Property Scoping**: `PropertiesService` verifies `property.tenantId === tenant.tenantId` and enforces `UserPropertyAccess` membership for non-owner/non-admin roles (`PROPERTY_MANAGER`, `REVENUE_MANAGER`, `STAFF`, `VIEWER`).

---

## 2. Authentication & Authorization (RBAC)

- **Passwords**: Hashed with **Argon2id** via `hash-wasm` (`memorySize: 65536`, `iterations: 3`, `parallelism: 1`).
- **Tokens**:
  - Short-lived JWT Access Token (15m).
  - Refresh Token (7d) stored as a **SHA-256 hash** in `refresh_tokens` (never raw) and delivered via `HttpOnly`, `SameSite=Lax` cookie (`Path=/api/v1/auth`), with rotation and family-wide revocation on reuse detection.
  - Login rate limiting via `LoginRateLimiterService` (5 failed attempts per 60s window per IP + email, backed by Redis with in-memory fallback).
- **Roles**:
  - `MINT_MASTER_ADMIN`: Platform-wide tenant/audit management (`PLATFORM_TENANTS_READ`, `PLATFORM_TENANTS_WRITE`, `PLATFORM_AUDIT_READ`). Provisioned via controlled environment bootstrap, never public registration.
  - `TENANT_OWNER`: Full access across all properties in their tenant.
  - `HOTEL_ADMIN`: Full administrative access across their tenant.
  - `PROPERTY_MANAGER`: Manage assigned properties and room types; read tenant users.
  - `REVENUE_MANAGER`: Read assigned properties and room types (Revenue & Pricing modules in Phases 9–10).
  - `STAFF`: Read assigned properties, room types, inventory, and rates; create, modify, and cancel reservations (`RESERVATIONS_READ`, `RESERVATIONS_WRITE`, all actions audited).
  - `VIEWER`: Read-only access to assigned properties, room types, inventory, rates, and reservations (`RESERVATIONS_READ`).

---

## 3. Credential & Secret Management

- **Zero Frontend Exposure**: OTA API keys, client secrets, and webhook secrets are NEVER returned in API responses to `apps/web` (only masked indicators like `****1234` and connection status).
- **Encryption at Rest (Phase 8B)**: OTA account credentials use AES-256-GCM with a cryptographically random 12-byte nonce, a 16-byte authentication tag and a stored key version. `ENCRYPTION_MASTER_KEY` supplies the active 32-byte base64 key. `ENCRYPTION_KEY_VERSION` identifies the active key version and `ENCRYPTION_PREVIOUS_KEYS_JSON` supplies optional older key versions for decryption and rotation. Application startup rejects missing or malformed keys, weak placeholders and invalid keyring entries.
- **No Secret Responses**: OTA account APIs return provider, status, property mapping and credential-configured/updated timestamps only. Ciphertext, nonce, authentication tag and plaintext credentials are never returned or logged.
- **Environment Hygiene**: `.env` is gitignored; `.env.example` contains only safe placeholders.

---

## 4. Transactional & Webhook Security

- **Inventory & Rates**: All inventory and rate mutations run inside `prisma.$transaction` with deterministic `SELECT ... FOR UPDATE` row locking ordered by date (`inventoryDate` / `rateDate`), enforced by PostgreSQL `CHECK` constraints (`chk_inventory_*`, `chk_rate_*`), optimistic concurrency (`expectedVersion` on `PUT /rates/day`), and deduplicated via `InventoryIdempotencyKey` / `RateIdempotencyKey`. `STAFF` and `VIEWER` have read-only access (`RATES_READ`, `INVENTORY_READ`).
- **Webhook Verification**: Inbound OTA webhooks verify HMAC signatures or mTLS/allowlisted provider IPs before parsing.
- **Idempotency**: Duplicate webhook deliveries or BullMQ retries are safely deduplicated via `reservation_events` and `sync_logs.idempotencyKey`.

---

## 5. Audit Logging

Immutable `audit_logs` capture:
- Login success/failure, password resets, and role/permission changes
- OTA connection creation, credential updates, and mapping changes
- Manual inventory stop-sell/allotment overrides
- Pricing recommendation approvals, edits, and rejections (`pricing_approval_logs`)
- **Guest PII Redaction**: `AuditService.SENSITIVE_KEY_PATTERN` redacts `guestName`, `guestEmail`, `guestPhone`, `email`, and `phone` (in addition to passwords, tokens, secrets, hashes, keys, authorization, and cookies) before persisting `audit_logs.metadataJson`. `ReservationsService` logs only non-PII booking metadata (`reservationCode`, `propertyId`, `source`, dates, counts, currency, totals, `cancellationReason`) across creation, modification, and cancellation, and hashes canonical requests with SHA-256 in `reservation_idempotency_keys`.

