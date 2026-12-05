# MINT – Database Schema Design

All tables reside in PostgreSQL and are managed via **Prisma ORM**.  
Every tenant-scoped table includes `tenantId` (UUID) and appropriate composite indexes starting with `(tenantId, ...)` to enforce isolation and query performance.

---

## 1. Entity Relationship Overview

- **Platform**: `Tenant`, `SubscriptionPlan`, `TenantSubscription`, `User`, `UserPropertyAccess`, `AuditLog`
- **Property & Product**: `Property`, `RoomType`, `RatePlan`, `InventoryDay`, `RateDay`
- **OTA Connectivity**: `OtaConnection`, `OtaRoomMapping`, `OtaRatePlanMapping`, `SyncLog`
- **Reservations**: `Reservation`, `ReservationRoom`, `ReservationEvent`
- **Revenue & Approval**: `Competitor`, `CompetitorRate`, `PricingRecommendation`, `PricingApprovalLog`
- **Notifications**: `Notification`

---

## 2. Core Table Definitions

### 2.1 Multi-Tenancy, Users & Subscriptions *(Implemented in Phase 2–3)*
- **`tenants`**: `id` (PK), `name`, `slug` (unique), `status` (`TRIAL | ACTIVE | SUSPENDED`), `tier` (`STARTER | GROWTH | ENTERPRISE`), `contactEmail`, `createdAt`, `updatedAt`.
- **`users`**: `id` (PK), `tenantId` (FK, nullable only for `MINT_MASTER_ADMIN`), `email` (unique), `passwordHash`, `fullName`, `role` (`MINT_MASTER_ADMIN | TENANT_OWNER | HOTEL_ADMIN | PROPERTY_MANAGER | REVENUE_MANAGER | STAFF | VIEWER`), `isActive`, `lastLoginAt`, `createdAt`, `updatedAt`.
- **`user_property_access`**: `id` (PK), `tenantId`, `userId` (FK), `propertyId` (FK) — unique `(userId, propertyId)`.
- **`refresh_tokens`**: `id` (PK), `userId` (FK), `tenantId` (nullable FK), `tokenFamily` (UUID), `tokenHash` (unique SHA-256), `expiresAt`, `revokedAt`, `replacedByTokenId`, `ipAddress`, `userAgent`, `createdAt`.
- **`audit_logs`**: `id` (PK), `tenantId` (nullable FK), `actorUserId` (nullable FK), `action`, `resourceType`, `resourceId`, `metadataJson`, `ipAddress`, `createdAt`.
- **`subscription_plans`**: `id` (PK), `code` (`STARTER | GROWTH | ENTERPRISE` unique), `name`, `maxProperties`, `maxRoomTypes`, `monthlyPriceCents`, `yearlyPriceCents`, `currency`, `featuresJson`, `isActive`, `createdAt`, `updatedAt`.
- **`tenant_subscriptions`**: `id` (PK), `tenantId` (unique FK), `planId` (FK), `status` (`TRIAL | ACTIVE | PAST_DUE | CANCELLED | EXPIRED`), `billingInterval` (`MONTHLY | YEARLY`), `provider` (nullable), `externalCustomerId` (nullable), `externalSubscriptionId` (nullable), `trialEndsAt`, `currentPeriodStart`, `currentPeriodEnd`, `createdAt`, `updatedAt`.

### 2.2 Properties & Room Types *(Implemented in Phase 2–4)*
- **`properties`**: `id` (PK), `tenantId` (FK), `name`, `propertyType` (`HOTEL | RESORT | LODGE | GUEST_HOUSE | SERVICED_APARTMENT`), `timezone` (IANA string), `currency` (ISO 4217), `countryCode`, `city`, `address`, `contactEmail`, `contactPhone`, `isActive`, `createdAt`, `updatedAt`.
- **`room_types`**: `id` (PK), `tenantId`, `propertyId` (FK), `code`, `name`, `description`, `totalPhysicalRooms` (int), `baseOccupancy`, `maxOccupancy`, `maxAdults`, `maxChildren`, `defaultBaseRate` (decimal), `isActive`, `createdAt`, `updatedAt`.
- *(Planned for Phase 6)*: `rate_plans`.

### 2.3 Centralized Inventory *(Phase 5)* & Rate Management *(Implemented in Phase 6)*
- **`inventory_days`**: `id` (PK), `tenantId` (FK), `propertyId` (FK), `roomTypeId` (FK), `inventoryDate` (`DATE`), `totalRooms` (int), `blockedRooms` (int), `reservedRooms` (int, ready for Phase 7), `availableRooms` (int), `stopSell` (boolean), `minimumStay` (int), `maximumStay` (int, nullable), `version` (int), `createdAt`, `updatedAt`.
  - Unique index: `(tenantId, propertyId, roomTypeId, inventoryDate)`.
  - PostgreSQL `CHECK` constraints: `chk_inventory_non_negative`, `chk_inventory_available_le_total`, `chk_inventory_balance` (`availableRooms = totalRooms - blockedRooms - reservedRooms`), `chk_inventory_stay_bounds`.
- **`inventory_idempotency_keys`**: `id` (PK), `tenantId`, `endpoint`, `idempotencyKey`, `responseJson`, `createdAt` — unique `(tenantId, endpoint, idempotencyKey)`.
- **`rate_plans`**: `id` (PK), `tenantId` (FK), `propertyId` (FK), `roomTypeId` (nullable FK), `code`, `name`, `description`, `mealPlan` (`ROOM_ONLY | BREAKFAST_INCLUDED | HALF_BOARD | FULL_BOARD | ALL_INCLUSIVE`), `isRefundable`, `isActive`, `createdAt`, `updatedAt`. Unique `(propertyId, code)`.
- **`rate_days`**: `id` (PK), `tenantId` (FK), `propertyId` (FK), `roomTypeId` (FK), `ratePlanId` (FK), `rateDate` (`DATE`), `baseRate` (`decimal(12,2)`), `currency` (`char(3)`), `minRate`, `maxRate`, `isActive`, `version` (int), `createdAt`, `updatedAt`.
  - Unique index: `(tenantId, propertyId, roomTypeId, ratePlanId, rateDate)`.
  - PostgreSQL `CHECK` constraints: `chk_rate_positive`, `chk_rate_min_positive`, `chk_rate_max_bounds`, `chk_rate_within_bounds`.
- **`rate_audit_logs`**: `id` (PK), `tenantId`, `propertyId`, `roomTypeId`, `ratePlanId`, `actorUserId`, `rateDate`, `previousRate`, `newRate`, `currency`, `reason`, `createdAt`.
- **`rate_idempotency_keys`**: `id` (PK), `tenantId`, `endpoint`, `idempotencyKey`, `responseJson`, `createdAt`.

### 2.4 OTA Connections, Mappings & Sync Logs
**Phase 8A foundation implemented.** The provider-independent OTA persistence layer is additive and does not add credential storage or queue/webhook implementations.

- **`ota_providers`**: `id` (PK), `code` (`BOOKING_COM | MAKEMYTRIP | GOIBIBO | AGODA | EXPEDIA | AIRBNB`), `name`, `description`, `isActive`, `capabilitiesJson`, timestamps.
  - Provider catalog is global rather than tenant-owned.
  - Unique index: `code`.
- **`ota_channel_accounts`**: `id` (PK), `tenantId` (FK), `propertyId` (FK), `providerId` (FK), `status` (`DISCONNECTED | CONNECTING | CONNECTED | ERROR | DISABLED`), `lastHealthCheckAt`, `lastSuccessfulSyncAt`, `lastErrorCode`, timestamps.
  - Tenant-owned account for one provider and property.
  - Phase 8B fields: `encryptedCredentials` (ciphertext only), `credentialNonce`, `credentialAuthTag`, `credentialKeyVersion`, `credentialsUpdatedAt`, `credentialsRevokedAt`.
  - Credentials are complete only when ciphertext, nonce, authentication tag and key version are all present.
  - Unique index: `(tenantId, propertyId, providerId)`.
  - Composite unique: `(tenantId, id)` supports tenant-safe relations.
- **`ota_property_mappings`**: `id` (PK), `tenantId`, `accountId` (FK), `propertyId` (FK), `externalPropertyId`, `externalPropertyName`, `status` (`ACTIVE | INACTIVE | INVALID`), timestamps.
  - Unique indexes: `(tenantId, accountId, propertyId)` and `(tenantId, accountId, externalPropertyId)`.
- **`ota_room_mappings`**: `id` (PK), `tenantId`, `accountId` (FK), `propertyId` (FK), `roomTypeId` (FK), `externalRoomId`, `externalRoomName`, `status`, timestamps.
  - Unique indexes: `(tenantId, accountId, roomTypeId)` and `(tenantId, accountId, externalRoomId)`.
- **`ota_rate_plan_mappings`**: `id` (PK), `tenantId`, `accountId` (FK), `propertyId` (FK), `roomTypeId` (FK), `ratePlanId` (FK), `externalRatePlanId`, `externalRatePlanName`, `status`, timestamps.
  - Unique indexes: `(tenantId, accountId, roomTypeId, ratePlanId)` and `(tenantId, accountId, externalRatePlanId)`.
- **`ota_sync_jobs`**: `id` (PK), `tenantId`, `accountId` (FK), `propertyId` (FK), `direction` (`OUTBOUND | INBOUND`), `entityType` (`INVENTORY | RATE | RESERVATION | CONNECTION | CATALOG`), `entityId`, `idempotencyKey`, `payloadHash`, `status` (`QUEUED | RUNNING | SUCCEEDED | FAILED | CANCELLED | DEAD_LETTERED`), attempt limits/timestamps/error code.
  - Unique index: `(tenantId, idempotencyKey)` for tenant-scoped deduplication.
- **`ota_sync_history`**: immutable attempt record with tenant/account/property/job, direction, entity type, idempotency key, status, attempt count, HTTP status, redacted error code/message, payload summary and timestamps.
  - *Phase 8E:* both sync tables are written by `OtaSyncRecorderService` with no schema change. `idempotencyKey` is `ota:v2:<sha256>:g<generation>` (74–82 chars, within `VARCHAR(128)`): the 71-character content key `ota:v2:` + SHA-256 of (tenant, account, direction, entity type, scope key, payload hash) identifies *what* a job would send, and the generation (a non-negative integer without leading zeros, starting at `0`) distinguishes separate jobs for identical content. Identical content is treated as a duplicate only while an earlier job for it is `QUEUED` or `RUNNING` (that job is returned); once that job is terminal (`SUCCEEDED`, `FAILED`, `CANCELLED` or `DEAD_LETTERED`), the same content is recorded again as a new job with the next generation, so a legitimate repeat is never blocked. Concurrent identical requests compute the same generation, and the unique `(tenantId, idempotencyKey)` constraint admits exactly one of them; the others re-read and return that job. `payloadHash` is a SHA-256 of the canonical payload (the payload itself is not stored), and `payloadSummaryJson` holds a whitelisted summary without rate amounts, credentials or guest data.
  - Unique index: `(tenantId, jobId, attemptCount)`.
- **`ota_webhook_events`**: `id` (PK), `tenantId`, `accountId` (FK), `propertyId` (FK), optional `reservationId` (FK), external event ID, event type, payload hash, status, signature-valid flag, received/processed timestamps and last error code.
  - Unique index: `(tenantId, accountId, externalEventId)`.
  - Stores no raw payload or credentials.

**Tenant safety:** `tenantId` is present on every tenant-owned OTA record. Composite foreign keys bind OTA accounts to `(tenantId, propertyId)`, room/rate mappings to tenant-scoped room/rate records, sync records to tenant-scoped accounts/properties, and webhook reservations to tenant-scoped reservations. Invalid cross-tenant relations are rejected by PostgreSQL.

### 2.5 Reservations *(Foundation Implemented in Phase 7A)*
- **`reservations`**: `id` (PK), `reservationCode` (unique), `tenantId` (FK), `propertyId` (FK), `source` (`DIRECT | BOOKING_COM | MAKEMYTRIP | GOIBIBO | AGODA | EXPEDIA | AIRBNB | OTHER`), `externalReservationId` (nullable), `status` (`CONFIRMED | MODIFIED | CANCELLED | UNMAPPED_ATTENTION_REQUIRED`), `checkInDate` (`DATE`), `checkOutDate` (`DATE`), `nights` (int), `currency` (`char(3)`), `totalAmount` (`decimal(12,2)`), `guestName`, `guestEmail`, `guestPhone`, `specialRequests`, `bookedAt`, `cancelledAt`, `cancellationReason`, `version` (int), `createdAt`, `updatedAt`.
  - Partial unique index: `(tenantId, propertyId, source, externalReservationId) WHERE "externalReservationId" IS NOT NULL`.
  - PostgreSQL `CHECK` constraints: `chk_reservation_dates` (`checkOutDate > checkInDate`), `chk_reservation_nights` (`nights >= 1`), `chk_reservation_total_non_negative` (`totalAmount >= 0`), `chk_reservation_currency_len` (`char_length(currency) = 3`).
- **`reservation_rooms`**: `id` (PK), `tenantId` (FK), `reservationId` (FK), `roomTypeId` (FK), `ratePlanId` (nullable FK), `quantity` (int), `adults` (int), `children` (int), `nightlyRatesJson` (immutable snapshot), `subtotalAmount` (`decimal(12,2)`), `createdAt`, `updatedAt`.
  - PostgreSQL `CHECK` constraints: `chk_reservation_room_quantity` (`quantity >= 1`), `chk_reservation_room_guests` (`adults >= 1 AND children >= 0`), `chk_reservation_room_subtotal` (`subtotalAmount >= 0`).
- **`reservation_events`**: `id` (PK), `tenantId` (FK), `reservationId` (nullable FK), `source`, `externalEventId`, `eventType` (`NEW | MODIFY | CANCEL`), `payloadHash`, `status` (`PROCESSED | DUPLICATE | FAILED`), `processedAt`, `createdAt`.
  - Unique index: `(tenantId, source, externalEventId)` for idempotency.
- **`reservation_idempotency_keys`** *(Phase 7C)*: `id` (PK), `tenantId`, `endpoint`, `idempotencyKey`, `requestHash` (SHA-256), `status` (`CLAIMED | COMPLETED`), `responseJson`, `createdAt`, `updatedAt`.
  - Unique index: `(tenantId, endpoint, idempotencyKey)`.

### 2.6 Revenue Management & Pricing Approval
- **`competitors`**: `id` (PK), `tenantId`, `propertyId` (FK), `name`, `externalSourceId`, `starRating`, `isActive`.
- **`competitor_rates`**: `id` (PK), `tenantId`, `competitorId` (FK), `date` (`DATE`), `roomCategory`, `rate` (decimal(12,2)), `currency`, `fetchedAt`.
- **`pricing_recommendations`**: `id` (PK), `tenantId`, `propertyId` (FK), `roomTypeId` (FK), `ratePlanId` (FK), `date` (`DATE`), `currentRate` (decimal(12,2)), `recommendedRate` (decimal(12,2)), `finalApprovedRate` (decimal(12,2), nullable), `confidenceScore` (decimal(5,2)), `reasonsJson` (structured array of drivers: occupancy, pickup, competitor delta, seasonality), `status` (`PENDING | APPROVED | EDITED_AND_APPROVED | REJECTED | EXPIRED`), `reviewedByUserId` (nullable FK), `reviewedAt`, `rejectionReason`.
- **`pricing_approval_logs`**: `id` (PK), `tenantId`, `recommendationId` (FK), `action` (`CREATED | APPROVED | EDITED_AND_APPROVED | REJECTED | PUBLISHED_TO_OTA`), `actorUserId`, `previousRate`, `newRate`, `notes`, `createdAt`.

### 2.7 Notifications & Audit
- **`notifications`**: `id` (PK), `tenantId`, `propertyId` (nullable), `userId` (nullable), `type`, `title`, `message`, `isRead`, `createdAt`.
- **`audit_logs`**: `id` (PK), `tenantId` (nullable for Master Admin), `actorUserId`, `action`, `resourceType`, `resourceId`, `metadataJson`, `ipAddress`, `createdAt`.

