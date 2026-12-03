# MINT – OTA Integration Architecture

## 1. Design Principles

1. **Adapter Pattern**: Every OTA integrates through an independent adapter implementing `OtaChannelAdapter`. Core engines never contain channel-specific XML/JSON formatting logic.
2. **Authorized Connectivity Only**: Integrations use approved OTA partner APIs or authorized connectivity-provider APIs. No scraping, unauthorized reverse-engineering, or fabricated credentials.
3. **Credential Isolation**: Per-property OTA credentials are encrypted at rest (AES-256-GCM) and decrypted only inside the backend worker/adapter execution context.
4. **Idempotency & Resilience**: All outbound pushes and inbound reservation events carry idempotency keys, exponential backoff retries via BullMQ, and Dead Letter Queue (DLQ) alerting.

---

## 2. Target Channels & Independent Adapters

| Channel | Adapter Module | Connectivity Model |
| :--- | :--- | :--- |
| **Booking.com** | `BookingComAdapter` | Approved Connectivity Partner / OTA XML/JSON API |
| **MakeMyTrip** | `MakeMyTripAdapter` | Authorized MMT Partner Connectivity API |
| **Goibibo** | `GoibiboAdapter` | Authorized Goibibo / Go-MMT Partner API |
| **Agoda** | `AgodaAdapter` | Approved Agoda YCS / Connectivity API |
| **Expedia** | `ExpediaAdapter` | Approved Expedia Partner Central / EQC API |
| **Airbnb** | `AirbnbAdapter` | Approved Airbnb Partner / Homes API (OAuth2) |

> **Note**: Exact endpoint schemas and certification steps depend on the chosen connectivity agreements/partner accounts. Adapters are built against a strict internal contract and tested against sandbox/mock servers until live partner certification is completed.

---

## 3. Common Adapter Interface (`OtaChannelAdapter`)

```typescript
export interface OtaChannelAdapter {
  readonly channel: OtaChannel;

  testConnection(credentials: DecryptedOtaCredentials): Promise<ConnectionHealthResult>;
  fetchRoomAndRateCatalog(credentials: DecryptedOtaCredentials, externalPropertyId: string): Promise<OtaCatalog>;
  pushInventory(context: AdapterContext, updates: InventoryPushItem[]): Promise<OtaSyncResult>;
  pushRatesAndRestrictions(context: AdapterContext, updates: RatePushItem[]): Promise<OtaSyncResult>;
  pullReservations(context: AdapterContext, since: Date): Promise<NormalizedReservationEvent[]>;
  verifyWebhookSignature(headers: Record<string, string>, rawBody: Buffer): boolean;
  parseWebhookPayload(rawBody: Buffer): NormalizedReservationEvent[];
}
```

---

## 4. Mapping Layer

Before any sync occurs for a property + OTA connection:
1. **Room Mapping (`ota_room_mappings`)**: Links MINT `RoomType` -> OTA `externalRoomId`.
2. **Rate Plan Mapping (`ota_rate_plan_mappings`)**: Links MINT `RatePlan` + `RoomType` -> OTA `externalRatePlanId`.
3. **Validation**: Outbound jobs skip unmapped room/rate combinations and log a warning rather than failing the entire property sync.

---

## 5. Queues, Rate Limiting & Error Handling

- **Queues**: `ota-inventory-sync`, `ota-rate-sync`, `ota-reservation-poll`.
- **Rate Limiting**: BullMQ group/limiter per `(otaConnectionId)` respects each OTA's partner API rate limits.
- **Retry Policy**: 5 attempts with exponential backoff (`5s`, `30s`, `2m`, `10m`, `30m`). Permanent `4xx` mapping/auth errors are flagged immediately without pointless retries and generate an operator notification.

---

## 6. Phase 8A Database and Architecture Foundation (Implemented)

Phase 8A adds the provider-independent persistence and relation skeleton required by later OTA integrations. It does not implement credential storage, BullMQ processing, webhook HTTP endpoints, or real provider adapters.

### Provider and account separation

- `OtaProvider` is the non-tenant provider catalog. It identifies approved providers and stores provider-level metadata/capabilities.
- `OtaChannelAccount` is the tenant-owned account record for one property and one provider. It stores connection lifecycle state only; no provider secret is present in the Phase 8A schema.
- `OtaPropertyMapping` links an account to a MINT `Property` and an external provider property ID.
- `OtaRoomMapping` links MINT `RoomType` records to external room IDs.
- `OtaRatePlanMapping` links MINT `RatePlan` and `RoomType` records to external provider rate-plan IDs.

### Synchronization and webhook persistence

- `OtaSyncJob` records durable provider synchronization intent, deterministic payload hash, idempotency key, status, attempt count and next retry time. The BullMQ queue implementation is deferred.
- `OtaSyncHistory` records redacted attempt outcomes and sync metadata. It must not contain credential values or guest PII.
- `OtaWebhookEvent` records the provider account, property, optional reservation, event type, payload hash, signature validation state and processing lifecycle. Raw webhook and decrypted credential data are not retained.

### Tenant boundaries

Every tenant-owned OTA record carries `tenantId`. Composite foreign keys and unique indexes bind accounts, properties, room types, rate plans, reservations, jobs and webhook events to the same tenant. For example:

- account property: `(tenantId, propertyId)` -> `properties(tenantId, id)`
- room mapping: `(tenantId, propertyId, roomTypeId)` -> `room_types(tenantId, propertyId, id)`
- rate mapping: `(tenantId, propertyId, ratePlanId)` -> `rate_plans(tenantId, propertyId, id)`
- sync and webhook records: `(tenantId, accountId)` -> `ota_channel_accounts(tenantId, id)`

The database therefore rejects cross-tenant account and mapping relations even if application code is bypassed.

### Model lifecycle

| Model | Initial lifecycle | Terminal or stable lifecycle |
| :--- | :--- | :--- |
| `OtaProvider` | Active/inactive catalog entry | Remains as a provider reference; account/provider FKs are restricted |
| `OtaChannelAccount` | `DISCONNECTED` or `CONNECTING` | `CONNECTED`, `ERROR`, or `DISABLED` |
| `OtaPropertyMapping` / `OtaRoomMapping` / `OtaRatePlanMapping` | `ACTIVE` | `INACTIVE` or `INVALID` |
| `OtaSyncJob` | `QUEUED` | `SUCCEEDED`, `FAILED`, `CANCELLED`, or `DEAD_LETTERED` |
| `OtaSyncHistory` | Attempt `startedAt` | Immutable completed attempt record |
| `OtaWebhookEvent` | `RECEIVED` | `PROCESSED`, `DUPLICATE`, `FAILED`, or `REJECTED` |

### Unique constraints and idempotency

- Provider code is unique.
- A tenant/property can have one account per provider.
- Property, room and rate mappings prevent duplicate internal or external IDs within an account.
- Sync jobs use tenant-scoped `(tenantId, idempotencyKey)` uniqueness.
- Webhook events use `(tenantId, accountId, externalEventId)` uniqueness.
- Sync history records attempts uniquely by `(tenantId, jobId, attemptCount)`.

## 7. Credential Security Design (Phase 8B, Not Implemented)

Credentials must remain outside frontend models and API responses. A later credential migration will add encrypted credential fields to `OtaChannelAccount` or a dedicated credential-secret relation, with the following design:

1. `ENCRYPTION_MASTER_KEY` is loaded only from environment configuration and never hardcoded or committed.
2. The master key is decoded as a 32-byte key and validated before use.
3. A random 12-byte nonce is generated per credential write.
4. A provider-specific or account-specific AES-256-GCM envelope encrypts the serialized credentials.
5. The database stores only ciphertext, nonce, algorithm version and key version; plaintext credentials are never written to Prisma models, audit logs or sync payload summaries.
6. Credential writes rotate the ciphertext/key version and revoke or replace prior active secrets.
7. Disabling or deleting an account revokes the active credential and marks it non-recoverable.
8. API responses expose connection status and masked metadata only.
9. Health, worker and adapter code decrypt credentials only in memory at the time of execution.

The current `ENCRYPTION_MASTER_KEY` validation has a development fallback and accepts a key as short as 16 characters. Phase 8B will remove that fallback in production: `NODE_ENV=production` will require a valid base64-encoded 32-byte key, reject weak placeholders, and fail startup instead of using or emitting credentials with an invalid key. Local development may retain an explicit generated key only.

## 8. Provider-Independent Adapter Architecture (Deferred Implementation)

The provider catalog and channel account records provide the boundary for a future `OtaChannelAdapter` contract. Core inventory, rate and reservation services must depend on normalized DTOs and not provider-specific XML/JSON or SDK types.

Separate responsibilities will remain:

1. Provider catalog: provider metadata and capability discovery.
2. Channel account: tenant/property/provider lifecycle and future encrypted credential reference.
3. Property mapping: external property identity.
4. Room mapping: external room identity.
5. Rate-plan mapping: external rate-plan identity.
6. Inventory publishing: normalized availability push through a BullMQ worker.
7. Rate publishing: approved normalized rates/restrictions through a BullMQ worker.
8. Reservation ingestion: signature verification, normalized event parsing and canonical reservation transaction.
9. Connection health: adapter test plus account status/error code updates.
10. Synchronization history: redacted attempt and outcome audit trail.

The following remain outside Phase 8A: real provider implementations, HTTP adapter clients, queue workers, scheduler, webhook endpoints, credential encryption/decryption and synchronization UI.

## 9. Phase 8B Secure Account Foundation (Implemented)

Phase 8B adds encrypted credential storage and tenant-scoped channel-account APIs. It does not add provider adapter network calls, BullMQ workers or webhook receivers.

- `OtaChannelAccount` now stores AES-256-GCM ciphertext, nonce, authentication tag and key version only.
- `CredentialEncryptionService` uses Node.js `crypto`, random 12-byte IVs and authenticated associated data tied to tenant, account and key version.
- `ENCRYPTION_MASTER_KEY` must be a canonical base64 encoding of exactly 32 bytes.
- `ENCRYPTION_KEY_VERSION` defaults to key version 1; `ENCRYPTION_PREVIOUS_KEYS_JSON` supplies optional older versions for decryption and rotation.
- Credential update replaces credentials. Credential rotation decrypts an existing envelope with the configured keyring and re-encrypts it with the active key version.
- Disconnect clears ciphertext/nonce/tag/key version and records a revocation timestamp.
- Account APIs derive tenant/property identity from authenticated context and enforce property access.
- Owner, hotel admin and property manager roles may manage accounts. Staff and viewers have read access only.
- API responses never include ciphertext, nonce, authentication tag or key-version secret metadata.
- Audit logs record account lifecycle operations but omit credential values and encrypted blobs.

