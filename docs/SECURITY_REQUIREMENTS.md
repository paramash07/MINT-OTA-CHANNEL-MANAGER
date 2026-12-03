# MINT – Security Requirements

## 1. Multi-Tenant Isolation

- **Backend Enforcement**: Every tenant-scoped NestJS route uses a `TenantContextGuard` that extracts `tenantId` from the verified JWT payload.
- **Database Scoping**: Every Prisma query/mutation on tenant-scoped tables MUST include `tenantId` in the `where` clause (reinforced by Prisma middleware/extension checks).
- **Property Scoping**: Non-owner users are further restricted by `user_property_access` rows so a manager at Property A cannot read or mutate Property B.

---

## 2. Authentication & Authorization (RBAC)

- **Passwords**: Hashed with Argon2id (or bcrypt with cost >= 12).
- **Tokens**:
  - Short-lived JWT Access Token (15m) signed with HS256/RS256.
  - Refresh Token (7d) stored as hashed token in DB and delivered via `HttpOnly`, `Secure`, `SameSite=Lax` cookie, with rotation on use.
- **Roles**:
  - `MINT_MASTER_ADMIN`: Platform-wide tenant/subscription management (no casual access to guest PII without audited support mode).
  - `TENANT_OWNER`: Full access across all properties in their tenant.
  - `PROPERTY_MANAGER`: Manage inventory, rates, mappings, reservations, and pricing approvals for assigned properties.
  - `REVENUE_MANAGER`: View inventory/reports, manage competitors, and approve/reject pricing recommendations.
  - `STAFF`: View reservations and inventory; cannot change OTA credentials or approve pricing.
  - `VIEWER`: Read-only dashboard and reporting access.

---

## 3. Credential & Secret Management

- **Zero Frontend Exposure**: OTA API keys, client secrets, and webhook secrets are NEVER returned in API responses to `apps/web` (only masked indicators like `****1234` and connection status).
- **Encryption at Rest**: `ota_connections.encryptedCredentials` uses AES-256-GCM with a per-record IV and an external `ENCRYPTION_MASTER_KEY` (supports key rotation via `encryptionKeyVersion`).
- **Environment Hygiene**: `.env` is gitignored; `.env.example` contains only safe placeholders.

---

## 4. Transactional & Webhook Security

- **Inventory & Reservations**: All mutations run inside `prisma.$transaction` with deterministic row locking to prevent race conditions and overselling.
- **Webhook Verification**: Inbound OTA webhooks verify HMAC signatures or mTLS/allowlisted provider IPs before parsing.
- **Idempotency**: Duplicate webhook deliveries or BullMQ retries are safely deduplicated via `reservation_events` and `sync_logs.idempotencyKey`.

---

## 5. Audit Logging

Immutable `audit_logs` capture:
- Login success/failure, password resets, and role/permission changes
- OTA connection creation, credential updates, and mapping changes
- Manual inventory stop-sell/allotment overrides
- Pricing recommendation approvals, edits, and rejections (`pricing_approval_logs`)
- Master Admin tenant status/subscription changes

