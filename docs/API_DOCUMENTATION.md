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

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/properties/:propertyId/ota-connections` | List configured OTA channels & health |
| `POST` | `/properties/:propertyId/ota-connections` | Save encrypted OTA credentials & test connectivity |
| `POST` | `/properties/:propertyId/ota-connections/:connId/mappings/rooms` | Map MINT room types to OTA room IDs |
| `POST` | `/properties/:propertyId/ota-connections/:connId/mappings/rates` | Map MINT rate plans to OTA rate plan IDs |
| `POST` | `/properties/:propertyId/ota-connections/:connId/full-sync` | Trigger manual full inventory & rate push |
| `GET` | `/properties/:propertyId/sync-logs` | Query outbound/inbound sync logs with filters |

### Phase 8B Channel Account APIs

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/properties/:propertyId/ota/providers` | List active provider catalog entries |
| `GET` | `/properties/:propertyId/ota/accounts` | List tenant/property OTA channel accounts |
| `POST` | `/properties/:propertyId/ota/accounts` | Create an account and optionally save AES-256-GCM encrypted credentials |
| `GET` | `/properties/:propertyId/ota/accounts/:accountId` | View non-sensitive account status and property mapping |
| `PATCH` | `/properties/:propertyId/ota/accounts/:accountId` | Update external property mapping settings |
| `PUT` | `/properties/:propertyId/ota/accounts/:accountId/credentials` | Replace credentials using the active encryption key |
| `POST` | `/properties/:propertyId/ota/accounts/:accountId/credentials/rotate` | Decrypt and re-encrypt existing credentials with the active key version |
| `POST` | `/properties/:propertyId/ota/accounts/:accountId/active` | Set account active state |
| `POST` | `/properties/:propertyId/ota/accounts/:accountId/activate` | Activate an account with stored credentials |
| `POST` | `/properties/:propertyId/ota/accounts/:accountId/deactivate` | Disable an account |
| `POST` | `/properties/:propertyId/ota/accounts/:accountId/disconnect` | Revoke credentials and disconnect an account |

---

## 6. Reservations *(Read/Create/Modify/Cancel Implemented in Phase 7C–7D; Frontend UI Pending)*

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/properties/:propertyId/reservations` | *(Phase 7D)* List reservations with pagination, search (`reservationCode`, `guestName`), status/source/date filters, and sorting (`RESERVATIONS_READ`) |
| `GET` | `/properties/:propertyId/reservations/:reservationId` | *(Phase 7D)* Get reservation detail with rooms, nightly rate snapshots, and history (`RESERVATIONS_READ`) |
| `GET` | `/properties/:propertyId/reservations/:reservationId/history` | *(Phase 7D)* Paginated non-PII reservation audit history (`RESERVATIONS_READ`) |
| `POST` | `/properties/:propertyId/reservations` | *(Phase 7C)* Create `DIRECT` reservation with atomic inventory allocation, `RateDay` / `defaultBaseRate` snapshot, and `idempotency-key` (`RESERVATIONS_WRITE`) |
| `PATCH` | `/properties/:propertyId/reservations/:reservationId` | *(Phase 7D)* Modify reservation dates, rooms, or guest details with net-delta inventory adjustment, `expectedVersion`, and `idempotency-key` (`RESERVATIONS_WRITE`) |
| `POST` | `/properties/:propertyId/reservations/:reservationId/cancel` | *(Phase 7D)* Cancel reservation, restore inventory atomically, require `expectedVersion` and `idempotency-key` (`RESERVATIONS_WRITE`) |
| `POST` | `/webhooks/ota/:channel` | *(Phase 8)* Inbound OTA webhook receiver |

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

