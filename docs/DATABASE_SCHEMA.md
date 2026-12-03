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

### 2.1 Multi-Tenancy, Users & Subscriptions
- **`tenants`**: `id` (PK), `name`, `slug` (unique), `status` (`TRIAL | ACTIVE | SUSPENDED`), `contactEmail`, `createdAt`, `updatedAt`.
- **`subscription_plans`**: `id` (PK), `code` (`STARTER | GROWTH | ENTERPRISE`), `name`, `maxProperties`, `maxRoomTypes`, `monthlyPriceCents`, `featuresJson`.
- **`tenant_subscriptions`**: `id` (PK), `tenantId` (FK), `planId` (FK), `status`, `currentPeriodStart`, `currentPeriodEnd`.
- **`users`**: `id` (PK), `tenantId` (FK, nullable only for `MINT_MASTER_ADMIN`), `email` (unique), `passwordHash`, `fullName`, `role` (`MINT_MASTER_ADMIN | TENANT_OWNER | PROPERTY_MANAGER | REVENUE_MANAGER | STAFF | VIEWER`), `isActive`, `lastLoginAt`.
- **`user_property_access`**: `id` (PK), `tenantId`, `userId` (FK), `propertyId` (FK) — unique `(userId, propertyId)`.

### 2.2 Properties, Room Types & Rate Plans
- **`properties`**: `id` (PK), `tenantId` (FK), `name`, `propertyType` (`HOTEL | RESORT | LODGE | GUEST_HOUSE | SERVICED_APARTMENT`), `timezone` (IANA string), `currency` (ISO 4217), `countryCode`, `city`, `address`, `isActive`.
- **`room_types`**: `id` (PK), `tenantId`, `propertyId` (FK), `code`, `name`, `totalPhysicalRooms` (int), `baseOccupancy`, `maxAdults`, `maxChildren`, `defaultBaseRate` (decimal).
- **`rate_plans`**: `id` (PK), `tenantId`, `propertyId` (FK), `code`, `name`, `mealPlan` (`RO | BB | HB | FB | AI`), `isRefundable`, `parentRatePlanId` (nullable FK for derived rates), `derivedAdjustmentType` (`PERCENT | FIXED | NONE`), `derivedAdjustmentValue` (decimal).

### 2.3 Centralized Inventory & Rate Calendars
- **`inventory_days`**: `id` (PK), `tenantId`, `propertyId`, `roomTypeId` (FK), `date` (`DATE`), `totalAllotment` (int), `bookedCount` (int), `availableCount` (int), `stopSell` (boolean), `version` (int, optimistic lock).
  - Unique index: `(tenantId, propertyId, roomTypeId, date)`.
- **`rate_days`**: `id` (PK), `tenantId`, `propertyId`, `roomTypeId` (FK), `ratePlanId` (FK), `date` (`DATE`), `baseRate` (decimal(12,2)), `minStay` (int), `maxStay` (int, nullable), `closedToArrival` (boolean), `closedToDeparture` (boolean), `source` (`MANUAL | APPROVED_RECOMMENDATION | DERIVED`), `approvedRecommendationId` (nullable FK).
  - Unique index: `(tenantId, propertyId, roomTypeId, ratePlanId, date)`.

### 2.4 OTA Connections, Mappings & Sync Logs
- **`ota_connections`**: `id` (PK), `tenantId`, `propertyId` (FK), `channel` (`BOOKING_COM | MAKEMYTRIP | GOIBIBO | AGODA | EXPEDIA | AIRBNB`), `externalPropertyId`, `encryptedCredentials` (text, AES-256-GCM), `encryptionKeyVersion`, `status` (`CONNECTED | ERROR | DISCONNECTED`), `lastHealthCheckAt`.
  - Unique index: `(tenantId, propertyId, channel)`.
- **`ota_room_mappings`**: `id` (PK), `tenantId`, `otaConnectionId` (FK), `roomTypeId` (FK), `externalRoomId`, `externalRoomName`, `isActive`.
- **`ota_rate_plan_mappings`**: `id` (PK), `tenantId`, `otaConnectionId` (FK), `ratePlanId` (FK), `roomTypeId` (FK), `externalRatePlanId`, `externalRatePlanName`, `isActive`.
- **`sync_logs`**: `id` (PK), `tenantId`, `propertyId`, `otaConnectionId` (FK), `direction` (`OUTBOUND | INBOUND`), `entityType` (`INVENTORY | RATE | RESERVATION`), `idempotencyKey`, `status` (`PENDING | SUCCESS | FAILED | RETRYING`), `attemptCount`, `httpStatus`, `errorMessage`, `payloadSummaryJson`, `createdAt`.

### 2.5 Reservations
- **`reservations`**: `id` (PK), `tenantId`, `propertyId` (FK), `channel` (`BOOKING_COM | ... | DIRECT`), `externalReservationId`, `status` (`CONFIRMED | MODIFIED | CANCELLED`), `guestName`, `guestEmail`, `guestPhone` (encrypted/masked as needed), `checkInDate` (`DATE`), `checkOutDate` (`DATE`), `totalAmount` (decimal(12,2)), `currency`, `rawPayloadHash`, `bookedAt`, `cancelledAt`.
  - Unique index: `(tenantId, propertyId, channel, externalReservationId)`.
- **`reservation_rooms`**: `id` (PK), `tenantId`, `reservationId` (FK), `roomTypeId` (FK), `ratePlanId` (nullable FK), `quantity` (int), `adults`, `children`, `nightlyRatesJson`.
- **`reservation_events`**: `id` (PK), `tenantId`, `reservationId` (FK), `externalEventId`, `eventType` (`NEW | MODIFY | CANCEL`), `processedAt`.
  - Unique index: `(tenantId, externalEventId)` for idempotency.

### 2.6 Revenue Management & Pricing Approval
- **`competitors`**: `id` (PK), `tenantId`, `propertyId` (FK), `name`, `externalSourceId`, `starRating`, `isActive`.
- **`competitor_rates`**: `id` (PK), `tenantId`, `competitorId` (FK), `date` (`DATE`), `roomCategory`, `rate` (decimal(12,2)), `currency`, `fetchedAt`.
- **`pricing_recommendations`**: `id` (PK), `tenantId`, `propertyId` (FK), `roomTypeId` (FK), `ratePlanId` (FK), `date` (`DATE`), `currentRate` (decimal(12,2)), `recommendedRate` (decimal(12,2)), `finalApprovedRate` (decimal(12,2), nullable), `confidenceScore` (decimal(5,2)), `reasonsJson` (structured array of drivers: occupancy, pickup, competitor delta, seasonality), `status` (`PENDING | APPROVED | EDITED_AND_APPROVED | REJECTED | EXPIRED`), `reviewedByUserId` (nullable FK), `reviewedAt`, `rejectionReason`.
- **`pricing_approval_logs`**: `id` (PK), `tenantId`, `recommendationId` (FK), `action` (`CREATED | APPROVED | EDITED_AND_APPROVED | REJECTED | PUBLISHED_TO_OTA`), `actorUserId`, `previousRate`, `newRate`, `notes`, `createdAt`.

### 2.7 Notifications & Audit
- **`notifications`**: `id` (PK), `tenantId`, `propertyId` (nullable), `userId` (nullable), `type`, `title`, `message`, `isRead`, `createdAt`.
- **`audit_logs`**: `id` (PK), `tenantId` (nullable for Master Admin), `actorUserId`, `action`, `resourceType`, `resourceId`, `metadataJson`, `ipAddress`, `createdAt`.

