# MINT – REST API Documentation

**Base URL**: `/api/v1`  
**Auth**: `Authorization: Bearer <JWT>` (HTTP-only cookie for refresh token)  
**Tenant Scoping**: Automatically derived from authenticated user context; Master Admin endpoints live under `/api/v1/admin/*`.

---

## 1. Authentication & Users

| Method | Endpoint | Description | Roles |
| :--- | :--- | :--- | :--- |
| `POST` | `/auth/register-hotel` | Register new tenant, initial property & owner | Public |
| `POST` | `/auth/login` | Authenticate and receive access + refresh tokens | Public |
| `POST` | `/auth/refresh` | Rotate refresh token and issue new access token | Authenticated |
| `POST` | `/auth/logout` | Revoke refresh token | Authenticated |
| `GET` | `/users` | List tenant users | `TenantOwner`, `PropertyManager` |
| `POST` | `/users` | Invite/create user with role & property scope | `TenantOwner`, `PropertyManager` |
| `PATCH` | `/users/:id` | Update role, active status, or property access | `TenantOwner` |

---

## 2. Mint Master Admin (`/api/v1/admin`)

| Method | Endpoint | Description | Roles |
| :--- | :--- | :--- | :--- |
| `GET` | `/admin/tenants` | List all hotel tenants & subscription status | `MintMasterAdmin` |
| `PATCH` | `/admin/tenants/:id/status` | Activate, suspend, or update tenant plan | `MintMasterAdmin` |
| `GET` | `/admin/sync-health` | Global OTA sync success/failure metrics | `MintMasterAdmin` |
| `GET` | `/admin/audit-logs` | Platform-wide security & admin audit logs | `MintMasterAdmin` |

---

## 3. Properties, Room Types & Rate Plans

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/properties` | List accessible properties for current tenant |
| `POST` | `/properties` | Create a new property |
| `PATCH` | `/properties/:propertyId` | Update property details (timezone, currency) |
| `GET` | `/properties/:propertyId/room-types` | List room types |
| `POST` | `/properties/:propertyId/room-types` | Create room type |
| `GET` | `/properties/:propertyId/rate-plans` | List rate plans |
| `POST` | `/properties/:propertyId/rate-plans` | Create base or derived rate plan |

---

## 4. Centralized Inventory & Rate Management

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/properties/:propertyId/inventory?from=YYYY-MM-DD&to=YYYY-MM-DD` | Fetch inventory matrix |
| `PUT` | `/properties/:propertyId/inventory/bulk` | Bulk update allotment or stop-sell; triggers OTA sync |
| `GET` | `/properties/:propertyId/rates?from=YYYY-MM-DD&to=YYYY-MM-DD` | Fetch rate & restriction calendar |
| `PUT` | `/properties/:propertyId/rates/bulk` | Manual bulk rate/restriction update; triggers OTA sync |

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

---

## 6. Reservations

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/properties/:propertyId/reservations` | List reservations (filter by channel, status, dates) |
| `GET` | `/properties/:propertyId/reservations/:id` | Get reservation detail + room breakdown |
| `POST` | `/webhooks/ota/:channel` | Inbound OTA webhook receiver (signature-verified, idempotent) |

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

