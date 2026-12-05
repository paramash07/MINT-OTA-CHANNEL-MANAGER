# MINT – REST API Documentation

**Base URL**: `/api/v1`  
**Auth**: `Authorization: Bearer <JWT>` (HTTP-only cookie for refresh token)  
**Tenant Scoping**: Automatically derived from authenticated user context; Master Admin endpoints live under `/api/v1/admin/*`.

---

## 1. Authentication & Users *(Implemented in Phase 3)*

| Method | Endpoint | Description | Roles |
| :--- | :--- | :--- | :--- |
| `POST` | `/auth/register-hotel` | Register new tenant, initial property & owner | Public |
| `POST` | `/auth/login` | Authenticate and receive access token + HTTP-only refresh cookie | Public |
| `POST` | `/auth/refresh` | Rotate refresh token and issue new access token | Public (cookie/token) |
| `POST` | `/auth/logout` | Revoke refresh token and clear cookie | Public (cookie/token) |
| `GET` | `/auth/me` | Return current authenticated session user | Authenticated |
| `GET` | `/users` | List tenant users | `USERS_READ` (`TENANT_OWNER`, `HOTEL_ADMIN`, `PROPERTY_MANAGER`) |
| `POST` | `/users` | Create user with role & tenant-verified property access | `USERS_WRITE` (`TENANT_OWNER`, `HOTEL_ADMIN`) |
| `PATCH` | `/users/:id/access` | Update role, active status, or property access | `USERS_WRITE` (`TENANT_OWNER`, `HOTEL_ADMIN`) |
| `GET` | `/users/audit-logs` | List tenant-scoped audit logs | `AUDIT_READ` (`TENANT_OWNER`, `HOTEL_ADMIN`) |

---

## 2. Mint Master Admin (`/api/v1/admin`) *(Implemented in Phase 3)*

| Method | Endpoint | Description | Roles |
| :--- | :--- | :--- | :--- |
| `GET` | `/admin/tenants` | List all hotel tenants & counts | `MINT_MASTER_ADMIN` |
| `PATCH` | `/admin/tenants/:id/status` | Update tenant status (`TRIAL`, `ACTIVE`, `SUSPENDED`) | `MINT_MASTER_ADMIN` |
| `GET` | `/admin/audit-logs` | Platform-wide security & admin audit logs | `MINT_MASTER_ADMIN` |

---

## 3. Properties, Room Types & Subscriptions *(Implemented in Phase 4)*

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/properties` | List accessible properties with pagination & filtering (`page`, `limit`, `search`, `propertyType`, `isActive`) |
| `POST` | `/properties` | Create a new property (enforces `SubscriptionPlan.maxProperties`) |
| `GET` | `/properties/:propertyId` | Get property details (tenant & `UserPropertyAccess` enforced) |
| `PATCH` | `/properties/:propertyId` | Update property details (timezone, currency, address, contact info) |
| `DELETE` | `/properties/:propertyId` | Deactivate a property (`isActive: false`) |
| `GET` | `/properties/:propertyId/room-types` | List room types with pagination & search |
| `POST` | `/properties/:propertyId/room-types` | Create room type (enforces `SubscriptionPlan.maxRoomTypes` & unique code) |
| `PATCH` | `/properties/:propertyId/room-types/:roomTypeId` | Update room type details & occupancy capacities |
| `DELETE` | `/properties/:propertyId/room-types/:roomTypeId` | Deactivate a room type (`isActive: false`) |
| `GET` | `/subscription` | Get authenticated tenant's subscription status & usage limits |
| `GET` | `/subscription/plans` | List available subscription plans (public, provider-independent) |

---

## 4. Centralized Inventory *(Implemented in Phase 5)* & Rate Management *(Phase 6)*

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/properties/:propertyId/inventory?roomTypeId=...&from=YYYY-MM-DD&to=YYYY-MM-DD` | Fetch inventory calendar (max 90 days) |
| `PUT` | `/properties/:propertyId/inventory/day` | Create/update single day inventory (supports `idempotency-key`) |
| `PUT` | `/properties/:propertyId/inventory/bulk` | Atomic bulk date-range update (supports `idempotency-key`) |
| `POST` | `/properties/:propertyId/inventory/adjust` | Atomic relative inventory adjustment with `FOR UPDATE` locking |
| `POST` | `/properties/:propertyId/inventory/block` | Block or release rooms (`BLOCK` / `RELEASE`) across a date range |
| `PATCH` | `/properties/:propertyId/inventory/stop-sell` | Toggle `stopSell` across a date range |
| `GET` | `/properties/:propertyId/inventory/history` | Paginated inventory audit history |
| `GET` | `/properties/:propertyId/rate-plans` | *(Phase 6)* List rate plans for property |
| `POST` | `/properties/:propertyId/rate-plans` | *(Phase 6)* Create rate plan (`RATES_WRITE`) |
| `PATCH` | `/properties/:propertyId/rate-plans/:ratePlanId` | *(Phase 6)* Edit or activate/deactivate rate plan |
| `GET` | `/properties/:propertyId/rates?roomTypeId=...&ratePlanId=...&from=...&to=...` | *(Phase 6)* Fetch daily rate calendar |
| `PUT` | `/properties/:propertyId/rates/day` | *(Phase 6)* Update single day rate with optimistic concurrency (`expectedVersion`) |
| `PUT` | `/properties/:propertyId/rates/bulk` | *(Phase 6)* Atomic bulk date-range rate update (`idempotency-key`) |
| `GET` | `/properties/:propertyId/rates/history` | *(Phase 6)* Paginated rate change audit history |

---

## 5. OTA Connections, Mappings & Sync Logs

OTA channel accounts, credentials and mappings are served under `/properties/:propertyId/ota` (Phase 8B and 8C.1–8C.3 sections below). The earlier planned `/properties/:propertyId/ota-connections/...` routes were never implemented and have been replaced by those endpoints.

**Planned (not implemented):** connection testing, synchronization and sync logs. No endpoint currently contacts an OTA provider.

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `POST` | *(planned, path to be defined)* | Trigger manual full inventory & rate push for an OTA account |
| `GET` | *(planned, path to be defined)* | Query outbound/inbound sync logs with filters |

### Phase 8B Channel Account APIs

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/properties/:propertyId/ota/providers` | List active provider catalog entries |
| `GET` | `/properties/:propertyId/ota/accounts` | List tenant/property OTA channel accounts |
| `POST` | `/properties/:propertyId/ota/accounts` | Create an account and optionally save AES-256-GCM encrypted credentials |
| `GET` | `/properties/:propertyId/ota/accounts/:accountId` | View non-sensitive account status and property mapping |
| `PATCH` | `/properties/:propertyId/ota/accounts/:accountId` | Update external property mapping settings (requires `ota_mappings:write` when mapping fields are sent; see Phase 8C.1) |
| `PUT` | `/properties/:propertyId/ota/accounts/:accountId/credentials` | Replace credentials using the active encryption key |
| `POST` | `/properties/:propertyId/ota/accounts/:accountId/credentials/rotate` | Decrypt and re-encrypt existing credentials with the active key version |
| `POST` | `/properties/:propertyId/ota/accounts/:accountId/active` | Set account active state |
| `POST` | `/properties/:propertyId/ota/accounts/:accountId/activate` | Activate an account with stored credentials |
| `POST` | `/properties/:propertyId/ota/accounts/:accountId/deactivate` | Disable an account |
| `POST` | `/properties/:propertyId/ota/accounts/:accountId/disconnect` | Revoke credentials and disconnect an account |

- **Permissions:** reads require `ota_accounts:read`; writes require `ota_accounts:write`. Sending property-mapping fields additionally requires `ota_mappings:write`.
- **Responses** contain provider, status, `credentialsConfigured`, credential updated/revoked timestamps, `lastHealthCheckAt`, `lastSuccessfulSyncAt`, `lastErrorCode` and active property mappings. They never contain credential values, ciphertext, nonce, authentication tag or key version.
- **Activation does not contact the OTA.** `activate` (and `active` with `true`) only checks that credentials are stored and not revoked, then sets status `CONNECTED`; otherwise it returns `400`. No provider connection test is performed, and `lastHealthCheckAt` / `lastSuccessfulSyncAt` are not set by any current endpoint.
- **Rotation does not contact the OTA.** `credentials/rotate` decrypts the stored credentials and re-encrypts them with the active key version (`400` if none are stored). It does not test, renew or change the credentials with the provider.
- **Duplicates:** one account per provider and property (`409`).

### Phase 8C.1 Property Mapping APIs

Reads require `ota_mappings:read`; writes require `ota_mappings:write` (separate from `ota_accounts:*`). Mappings are never hard-deleted; deactivation sets `status = INACTIVE`. Within a tenant, an external property ID of a provider may be `ACTIVE` on only one MINT property (`409` otherwise).

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/properties/:propertyId/ota/property-mappings?status=` | List the property's OTA property mappings, optionally filtered by `ACTIVE` / `INACTIVE` / `INVALID` |
| `GET` | `/properties/:propertyId/ota/accounts/:accountId/property-mapping` | View the account's property mapping (`404` if none) |
| `PUT` | `/properties/:propertyId/ota/accounts/:accountId/property-mapping` | Create (as `ACTIVE`) or replace `externalPropertyId` / `externalPropertyName`; an existing mapping keeps its status |
| `POST` | `/properties/:propertyId/ota/accounts/:accountId/property-mapping/activate` | Reactivate a mapping (re-checks duplicate external IDs) |
| `POST` | `/properties/:propertyId/ota/accounts/:accountId/property-mapping/deactivate` | Set a mapping `INACTIVE` |

#### Property-mapping fields on the Phase 8B account endpoints

`POST /properties/:propertyId/ota/accounts` and `PATCH /properties/:propertyId/ota/accounts/:accountId` still accept `externalPropertyId` / `externalPropertyName`, but these changes now go through the same write path as the mapping API. Behaviour changes since Phase 8B:

- Sending either field requires `ota_mappings:write` in addition to `ota_accounts:write` (`403` otherwise). Requests without these fields are unaffected.
- `PATCH` no longer reactivates an `INACTIVE` mapping; it only changes the external ID/name. Use `.../property-mapping/activate`.
- Duplicate active external property IDs within the tenant and provider are rejected with `409`. On `POST`, the account is not created (the whole request rolls back).
- `externalPropertyId` must be non-empty and contain no control characters (`400`). Previously an empty string was silently ignored on `POST`.
- `externalPropertyName` (here and on the property-mapping `PUT`) may be empty but must not contain control characters, including NUL, tabs and line breaks (`400`). Ordinary Unicode is allowed.
- `externalPropertyName` without `externalPropertyId` returns `400` on `POST`, and on `PATCH` when the account has no mapping yet. Previously it was silently ignored.
- Mapping changes are audited as `OTA_PROPERTY_MAPPING_CREATED` / `OTA_PROPERTY_MAPPING_UPDATED`, in addition to `OTA_ACCOUNT_CREATED` / `OTA_ACCOUNT_UPDATED` (which now records `propertyMappingChanged`).

### Phase 8C.2 Room Mapping APIs

A room mapping links one MINT room type to one external room ID on one OTA channel account. Reads require `ota_mappings:read`; every write requires `ota_mappings:write` (checked by the route guard and again in the service). No other API, including the OTA account endpoints, can create or change room mappings.

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/properties/:propertyId/ota/room-mappings?status=&accountId=&roomTypeId=` | List the property's room mappings across accounts, with optional filters |
| `GET` | `/properties/:propertyId/ota/accounts/:accountId/room-mappings?status=&roomTypeId=` | List one account's room mappings |
| `GET` | `/properties/:propertyId/ota/accounts/:accountId/room-mappings/:roomTypeId` | View the room type's mapping on the account (`404` if none) |
| `PUT` | `/properties/:propertyId/ota/accounts/:accountId/room-mappings/:roomTypeId` | Create (as `ACTIVE`) or replace `externalRoomId` / `externalRoomName`; an existing mapping keeps its status |
| `POST` | `/properties/:propertyId/ota/accounts/:accountId/room-mappings/:roomTypeId/activate` | Explicitly reactivate a mapping |
| `POST` | `/properties/:propertyId/ota/accounts/:accountId/room-mappings/:roomTypeId/deactivate` | Set a mapping `INACTIVE` |

Validation and rules:

- **Body:** `externalRoomId` is required, at most 150 characters, non-empty after trimming and free of control characters. `externalRoomName` is optional, at most 255 characters and free of control characters (including NUL, tabs and line breaks; ordinary Unicode is allowed); omitting it on `PUT` clears it. Unknown fields return `400`.
- **Ownership:** the property, OTA account and room type must all belong to the caller's tenant, and the account and room type must belong to the property in the path (`404` otherwise). Users other than tenant owners and hotel admins must be assigned to the property (`403`).
- **Preconditions (`409`):** creating or reactivating a mapping requires an active room type and an `ACTIVE` property mapping on the account. Updating an existing mapping's external identity does not.
- **Uniqueness (`409`):** per account, one mapping per room type, and one room type per external room ID. Both rules include `INACTIVE` mappings: to move an external room ID to another room type, first change the old mapping's ID. The same external room ID may be used on a different account. Concurrent duplicate requests resolve to one mapping; the others get `409`, enforced by database unique constraints.
- **Lifecycle:** mappings are never hard-deleted. `PUT` never changes an existing mapping's status, and reactivation only happens through `.../activate`. Deactivating a room type or the property mapping does not change existing room-mapping statuses.
- **Audit:** `OTA_ROOM_MAPPING_CREATED`, `_UPDATED`, `_ACTIVATED` and `_DEACTIVATED`, with room type, external IDs and previous values; requests that change nothing are not audited. Responses and audit entries never include OTA credentials.
- **Database integrity:** foreign keys bind each mapping to `(tenantId, propertyId)` of its OTA account and of its room type (migration `20261204200000_add_ota_room_mapping_account_integrity`).

### Phase 8C.3 Rate Plan Mapping APIs

A rate-plan mapping links one MINT **room type + rate plan** pair to one external rate-plan ID on one OTA channel account. It always sits under the room mapping for the same account and room type, so the OTA product is identified by the external room ID plus the external rate-plan ID. Reads require `ota_mappings:read`; writes require `ota_mappings:write`. Both are checked by the route guard and again in the service. No other API, including the OTA account endpoints, can create or change rate-plan mappings.

`…/:ratePlanId` below is short for `/properties/:propertyId/ota/accounts/:accountId/room-mappings/:roomTypeId/rate-plan-mappings/:ratePlanId`.

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/properties/:propertyId/ota/rate-plan-mappings?status=&accountId=&roomTypeId=&ratePlanId=` | List the property's rate-plan mappings across accounts, with optional filters |
| `GET` | `/properties/:propertyId/ota/accounts/:accountId/rate-plan-mappings?status=&roomTypeId=&ratePlanId=` | List one account's rate-plan mappings |
| `GET` | `…/:ratePlanId` | View the mapping (`404` if none) |
| `PUT` | `…/:ratePlanId` | Create (as `ACTIVE`) or replace `externalRatePlanId` / `externalRatePlanName`; an existing mapping keeps its status |
| `POST` | `…/:ratePlanId/activate` | Explicitly reactivate a mapping |
| `POST` | `…/:ratePlanId/deactivate` | Set a mapping `INACTIVE` |

Validation and rules:

- **Body:** `externalRatePlanId` is required, at most 150 characters, non-empty after trimming and free of control characters. `externalRatePlanName` is optional, at most 255 characters and free of control characters (including NUL, tabs and line breaks; ordinary Unicode is allowed); omitting it on `PUT` clears it. Unknown fields return `400`.
- **Ownership (`404`):** the property, OTA account, room type and rate plan must all belong to the caller's tenant and to the property in the path. Users other than tenant owners and hotel admins must be assigned to the property (`403`).
- **Applicability (`400`):** the rate plan must apply to the room type. A rate plan whose `roomTypeId` is null applies to every room type; otherwise it must equal the mapped room type. This is the same rule as the rates module.
- **Prerequisites (`409`):** creating or reactivating a mapping requires an active room type, an active rate plan, an `ACTIVE` property mapping on the account, and an `ACTIVE` room mapping for the account and room type. Updating an existing mapping's external identity does not.
- **Uniqueness (`409`):** per account, one mapping per (room type, rate plan) pair, and one pair per external rate-plan ID. Both rules include `INACTIVE` mappings, which keep their identifiers. The same MINT rate plan, and the same external rate-plan ID, may be mapped on different OTA accounts. Concurrent duplicate requests resolve to one mapping; the others receive `409` and never a `500`.
- **Lifecycle:** mappings are never hard-deleted. `PUT` never changes an existing mapping's status, and reactivation only happens through `…/activate`. Other APIs do not cascade status changes into rate-plan mappings.
- **`syncReadiness` (read-only):** every response includes `{ ready, blockers }`, computed when the response is built. Possible blockers are `MAPPING_INACTIVE`, `MAPPING_INVALID`, `ACCOUNT_NOT_CONNECTED`, `PROPERTY_MAPPING_INACTIVE`, `ROOM_MAPPING_INACTIVE`, `ROOM_TYPE_INACTIVE` and `RATE_PLAN_INACTIVE`. It describes whether a future sync could publish the mapping; no OTA calls are made.
- **Audit:** `OTA_RATE_PLAN_MAPPING_CREATED`, `_UPDATED`, `_ACTIVATED` and `_DEACTIVATED`, with room type and rate plan codes, the external room and rate-plan IDs, and previous values. Requests that change nothing are not audited. Responses and audit entries never include OTA credentials.
- **Database integrity** (migration `20261204210000_add_ota_rate_plan_mapping_integrity`): foreign keys bind each mapping to its account's `(tenantId, propertyId)` and require a room mapping with the same `(tenantId, accountId, roomTypeId)`. The existing room type and rate plan keys already cover `(tenantId, propertyId)`.
- **Future scope (not implemented):** derived rate rules (for example `-10%` of BAR), tax flags and other pricing logic on mappings (SRS #10). Relaxing external rate-plan ID uniqueness requires a separate review against provider documentation.

---

## 6. Reservations *(Read/Create/Modify/Cancel Implemented in Phase 7C–7D; Frontend UI Implemented in Phase 7E)*

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/properties/:propertyId/reservations` | *(Phase 7D)* List reservations with pagination, search (`reservationCode`, `guestName`), status/source/date filters, and sorting (`RESERVATIONS_READ`) |
| `GET` | `/properties/:propertyId/reservations/:reservationId` | *(Phase 7D)* Get reservation detail with rooms, nightly rate snapshots, and history (`RESERVATIONS_READ`) |
| `GET` | `/properties/:propertyId/reservations/:reservationId/history` | *(Phase 7D)* Paginated non-PII reservation audit history (`RESERVATIONS_READ`) |
| `POST` | `/properties/:propertyId/reservations` | *(Phase 7C)* Create `DIRECT` reservation with atomic inventory allocation, `RateDay` / `defaultBaseRate` snapshot, and `idempotency-key` (`RESERVATIONS_WRITE`) |
| `PATCH` | `/properties/:propertyId/reservations/:reservationId` | *(Phase 7D)* Modify reservation dates, rooms, or guest details with net-delta inventory adjustment, `expectedVersion`, and `idempotency-key` (`RESERVATIONS_WRITE`) |
| `POST` | `/properties/:propertyId/reservations/:reservationId/cancel` | *(Phase 7D)* Cancel reservation, restore inventory atomically, require `expectedVersion` and `idempotency-key` (`RESERVATIONS_WRITE`) |
| `POST` | `/webhooks/ota/:channel` | *(Phase 8, planned — not implemented)* Inbound OTA webhook receiver |

---

## 7. Revenue Management & Pricing Approval

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/properties/:propertyId/recommendations` | List pricing recommendations (filter by `PENDING`, `APPROVED`, dates) |
| `POST` | `/properties/:propertyId/recommendations/generate` | Trigger on-demand recommendation run |
| `POST` | `/properties/:propertyId/recommendations/:id/approve` | Approve recommendation (with optional edited rate) & push to OTAs |
| `POST` | `/properties/:propertyId/recommendations/:id/reject` | Reject recommendation with reason |
| `POST` | `/properties/:propertyId/recommendations/bulk-approve` | Bulk approve multiple recommendations & queue OTA sync |
| `GET` | `/properties/:propertyId/recommendations/history` | View approval/rejection audit history |
| `GET` | `/properties/:propertyId/competitors` | List configured competitors & latest rate benchmarks |
| `POST` | `/properties/:propertyId/competitors` | Add competitor property for tracking |

---

## 8. Reporting & Notifications

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/properties/:propertyId/reports/revenue` | Revenue, ADR, RevPAR, Occupancy, Channel Mix |
| `GET` | `/notifications` | List unread/recent notifications for user |
| `PATCH` | `/notifications/:id/read` | Mark notification as read |

