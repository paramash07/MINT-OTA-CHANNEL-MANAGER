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

> **Superseded by the Phase 8E capability-based contract (§11).** OTAs do not share identical capabilities, so the implemented interface declares capabilities per adapter instead of requiring every method below. The original planning sketch is kept for reference:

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

## 7. Credential Security Design (Phase 8B, Implemented — see §9)

Credentials must remain outside frontend models and API responses. Phase 8B (migration `20261203212000_add_ota_credentials`) added the encrypted credential fields to `OtaChannelAccount` following this design:

1. `ENCRYPTION_MASTER_KEY` is loaded only from environment configuration and never hardcoded or committed.
2. The master key is decoded as a 32-byte key and validated before use.
3. A random 12-byte nonce is generated per credential write.
4. A provider-specific or account-specific AES-256-GCM envelope encrypts the serialized credentials.
5. The database stores only ciphertext, nonce, algorithm version and key version; plaintext credentials are never written to Prisma models, audit logs or sync payload summaries.
6. Credential writes rotate the ciphertext/key version and revoke or replace prior active secrets.
7. Disabling or deleting an account revokes the active credential and marks it non-recoverable.
8. API responses expose connection status and masked metadata only.
9. Health, worker and adapter code decrypt credentials only in memory at the time of execution.

`ENCRYPTION_MASTER_KEY` validation has no development fallback. In every environment, startup fails unless the key is the canonical base64 encoding of exactly 32 bytes and contains no placeholder words (`replace`, `placeholder`, `example`, `weak`). Each `ENCRYPTION_PREVIOUS_KEYS_JSON` entry must also be a base64-encoded 32-byte key under a positive integer version.

## 8. Provider-Independent Adapter Architecture (Framework Implemented in Phase 8E — see §11)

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

The following remain outside Phase 8A: real provider implementations, HTTP adapter clients, queue workers, scheduler, webhook endpoints, credential encryption/decryption (since delivered in Phase 8B) and synchronization UI.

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

## 10. Phase 8D Channel Management & Mapping UI (Implemented)

Phase 8D adds the `/channels` page in `apps/web` on top of the Phase 8B and 8C.1–8C.3 endpoints. It adds no backend, schema, adapter, queue or webhook code.

- **Status wording:** account status `CONNECTED` is shown as "Account enabled", with "Connection not verified" and "Synchronization not started" unless the backend returns real `lastHealthCheckAt` / `lastSuccessfulSyncAt` values. No endpoint sets those values yet, and the UI never simulates them. Rotation is described as re-encryption only.
- **Credentials:** entered as generic key/value fields, because providers have no credential schema in MINT; requirements depend on each provider's authorized integration specification. Values are write-only password inputs held only in component memory, cleared after a successful save, on cancel and on unmount, never displayed, logged or written to browser storage.
- **Authorization:** controls are gated separately by `ota_accounts:*` and `ota_mappings:*`, but the backend remains the authority. The UI reports `401`, `403`, `404`, `409` and validation errors and keeps the user's input on failure.
- **Property scope:** only properties returned by `/properties` for the authenticated user can be selected. Changing property resets all account and mapping state and ignores late responses for the previous property.
- **Readiness:** `syncReadiness` is displayed as returned by the backend. "Mapping complete" means eligible for future synchronization; nothing is sent to an OTA.


## 11. Phase 8E OTA Provider Adapter Framework (Implemented)

Phase 8E is a proposed subphase under roadmap Phase 8. It adds the provider-independent adapter framework in `apps/api/src/ota/adapters/` and supporting services in `apps/api/src/ota/`. It makes **no live OTA calls**, adds **no HTTP endpoints, queues, workers, webhooks or migrations**, and does not change any Phase 8A–8D API or UI behavior.

### Hybrid connectivity

An adapter's descriptor declares its route: `DIRECT` (one OTA's own authorized API) or `CONNECTIVITY_PARTNER` (an authorized partner that may serve several OTAs, identified by `partnerKey`). Several adapters may serve the same OTA. The registry resolves by adapter id, or by provider when exactly one adapter serves it; ambiguous resolution fails with `OTA_ADAPTER_AMBIGUOUS`. Shared business logic (resolver, recorder, retry policy) never depends on the route. Storing a per-account route choice is not part of 8E and will need a schema change when the first real alternative route exists.

### Capability-based contract and versioned descriptors

- `OtaChannelAdapter` = `descriptor` + `capabilities`. Capabilities: `connectionTest`, `availabilityPush`, `ratePush`, `reservationPull`, `webhookIngest`, `catalogFetch`. An adapter implements only what it declares; `registry.requireCapability()` throws `UNSUPPORTED` (`OTA_CAPABILITY_NOT_SUPPORTED`) otherwise.
- `AdapterDescriptor` carries `descriptorSchemaVersion`, `adapterId`, semantic `adapterVersion`, route, `partnerKey`, served providers, `integrationStatus` (`NOT_IMPLEMENTED | SANDBOX_ONLY | CERTIFIED | TEST_ONLY`), per-capability declarations (e.g. accepted restrictions, batch size), exact `allowedHosts` and provenance notes. Capabilities are defined in code descriptors; the `ota_providers.capabilities` column is left unused.
- The registry validates every descriptor at startup (ids, versions, route rules, declared = implemented capabilities, hosts) and **refuses `TEST_ONLY` adapters** unless a test constructs it with `allowTestOnlyAdapters`.

### Provider placeholders

Booking.com, Agoda, MakeMyTrip, Goibibo, Expedia and Airbnb each have a separate adapter folder under `adapters/providers/`. All six are `NOT_IMPLEMENTED`: no capabilities, no hosts, no endpoints, no authentication scheme and no credential field names, because no authorized provider specification has been supplied. Every capability request fails as unsupported; none can report success.

### Normalized data

`AvailabilityUpdate` (full state per external room and property-local date: available rooms, stop-sell, min/max stay; CTA/CTD are not modelled in MINT), `RateUpdate` (decimal-string amount and currency, no conversion), `PushResult` (per-item accepted/rejected), `ConnectionTestResult`, `NormalizedReservationEvent` (parse-only shape for proposed Phase 8G) and catalog types. Provider wire formats never leave a provider folder.

### Errors and retries

`OtaAdapterError` categories: `AUTH`, `PERMISSION`, `VALIDATION`, `MAPPING`, `RATE_LIMITED`, `TRANSIENT`, `UNAVAILABLE`, `TIMEOUT`, `UNSUPPORTED`, `NOT_CONFIGURED`, `UNKNOWN`. Codes are sanitized to ≤100 characters; messages have control characters, e-mail addresses and long digit runs removed and are capped at 1000 characters. Unexpected errors are wrapped without their message. `decideRetry` implements §5: backoff 5s, 30s, 2m, 10m, 30m; provider `Retry-After` honoured up to 1 hour; permanent categories fail immediately (`FAILED`); exhausted retryable failures are `DEAD_LETTERED`.

### Credential access boundary

`OtaCredentialAccessService.openCredentials({ tenantId, propertyId, accountId })` loads the account by all three ids together and releases credentials only when the tenant is not `SUSPENDED` (`OTA_TENANT_SUSPENDED`), the property is active (`OTA_PROPERTY_INACTIVE`), the account is `CONNECTED` and credentials are stored and not revoked. It decrypts per call (nothing is cached) and returns a `CredentialHandle`. The handle keeps values in a private field, renders as `[REDACTED]` in JSON, inspection and strings, and exposes single values only (`getString`/`get`). **Disposal is the caller's responsibility:** nothing disposes a handle automatically, so callers must call `dispose()` (in a `finally`) when the attempt ends. Decryption failures are reported as `OTA_CREDENTIALS_UNREADABLE` without detail. No HTTP path calls this service in 8E.

### HTTP transport and host allowlist

Adapters use an injected `OtaHttpTransport`, never `fetch` directly. A network-capable transport can only be built as `GuardedHttpTransport` around a low-level `OtaRawHttpConnector`, and the guard itself enforces:

- **Host:** exact HTTPS origin allowlist (no wildcards, IP literals or user-info); a `Host` header override is refused.
- **Deadline:** one guard-owned timer covers connect, headers and body (default 15 s, max 60 s). On expiry the connector's `AbortSignal` is aborted and the call rejects with `OTA_REQUEST_TIMEOUT` even if the connector ignores the signal. Caller aborts are propagated (`OTA_REQUEST_ABORTED`).
- **Redirects:** the connector is asked for `redirect: 'manual'`; any 3xx response, or a response the connector reports as `redirected`, is refused (`OTA_REDIRECT_REFUSED`).
- **Size:** a declared `Content-Length` over the cap is refused before reading; the body is consumed as a stream and reading stops as soon as the cap (default 5 MB) is exceeded (`OTA_RESPONSE_TOO_LARGE`).
- **Configuration:** `defaultTimeoutMs` (1–60 000), `maxResponseBytes` (1–20 MB) and per-request `timeoutMs` (positive, finite) are validated.

These checks are verified with in-memory connectors only. Two properties depend on a future real connector honouring its contract: that it actually issues manual-redirect requests, and that it stops network I/O when its signal is aborted (the guard returns on time either way). The only implementation shipped is `NoNetworkHttpTransport`, which refuses every request (`OTA_NETWORK_DISABLED`) both as a transport and as a connector.

### Mapping resolver

`OtaMappingResolverService` converts MINT records into normalized updates for one account, scoped by tenant, property and account. Every call re-reads state; nothing is cached. It requires a non-suspended tenant (`TENANT_SUSPENDED`), an active property (`PROPERTY_INACTIVE`), an enabled account and an `ACTIVE` property mapping, uses only `ACTIVE` room mappings on active room types, and uses the shared `computeSyncReadiness` rule (extracted unchanged from Phase 8C.3 into `ota/sync-readiness.ts`) for rate-plan mappings. It also re-checks that each mapped rate plan still applies to its room type (a non-null `roomTypeId` must match), reporting `RATE_PLAN_NOT_APPLICABLE`; this resolver-only blocker is not added to the 8C.3 API's `syncReadiness`, whose behavior is unchanged. Unmapped, inactive or invalid items and inactive rate days are skipped and reported. Date ranges are limited to 366 days.

**Pricing approval check — limitation.** Rate updates require a `RatePushIntent`: `RATE_CALENDAR`, or `PRICING_RECOMMENDATION` with `approvalStatus: 'APPROVED'`; anything else is refused before any data is read. This check **only validates the intent supplied by the caller**. It does **not** verify a stored approval record (none exists before Phase 10), so an untrusted caller could fabricate it, and it does not bind recorded jobs or direct adapter calls (`pushRates`). It is a placeholder, not an enforced approval gate. Verification of an actual stored approval must be implemented before Phase 8F enables any rate synchronization (see the Phase 8F requirements below).

### Sync recorder, idempotency and redaction

`OtaSyncRecorderService` uses the Phase 8A tables without schema changes:

- `recordJob` checks that the account belongs to the tenant and property, that the tenant is not suspended and the property is active, and that `maxAttempts` is an integer from 1 to 10. It hashes the canonical payload (SHA-256) and derives a content key `"ota:v2:" + sha256(tenant, account, direction, entity type, scope, payload hash)`. The payload itself is never stored.
- **Idempotency:** identical content is a duplicate only while a job for it is active (`QUEUED` or `RUNNING`); that job is returned with `duplicate: true`. After a terminal outcome (`SUCCEEDED`, `FAILED`, `CANCELLED`, `DEAD_LETTERED`) the same content is recorded as a new job, so a value changed back (4500 → 5000 → 4500) or a fixed failure is never blocked. Each row stores `contentKey + ":g" + generation`. Concurrent identical calls compute the same generation; the existing unique `(tenantId, idempotencyKey)` index admits exactly one and the others re-read and return it.
- `startAttempt` atomically claims a `QUEUED` job (`RUNNING`, attempt +1); concurrent claims admit one. It does not yet check `nextAttemptAt` or apply a lease (Phase 8F requirements).
- `completeAttempt` writes one immutable `ota_sync_history` row per attempt and moves the job to `SUCCEEDED`, back to `QUEUED` with backoff, `FAILED` or `DEAD_LETTERED`. Push results with rejected items are a permanent failure (`OTA_ITEMS_REJECTED`).
- `payloadSummaryJson` holds only a whitelisted summary: kind, counts, date bounds, up to 50 external room/rate-plan ids, currencies and accepted/rejected/skipped counts — **no rate amounts, credentials, guest data or provider bodies**.
- The recorder never updates `lastHealthCheckAt`, `lastSuccessfulSyncAt`, `lastErrorCode` or account status.

### Test-only mock adapter

`adapters/testing/` contains `MockOtaAdapter` (scriptable success, partial rejection, classified failures, unexpected throws) and the reusable adapter contract suite. The folder is excluded from the production build (`tsconfig.build.json`), production code is tested not to import it, and the registry refuses `TEST_ONLY` adapters outside tests. All mock results are simulated and are never real provider responses.


### Phase 8G.4.1 durable reservation snapshots (mock-only)

The verified webhook route may store a versioned, allowlisted reservation snapshot in `ota_webhook_payloads`. PostgreSQL binds each envelope to exactly one receipt and its tenant, property and account. AES-256-GCM authenticates those IDs, the receipt UUID, the schema and key versions, the SHA-256 body digest and expiry. The receipt and inbound job commit together with the envelope. Raw requests, signatures and guest fields are excluded. No reservation or inventory mutation occurs in this phase. The eventual canonical guest name for these events is the fixed label `OTA guest`.

Snapshot encryption uses `OTA_WEBHOOK_PAYLOAD_KEYS_JSON`, a JSON array of distinct entries with a positive integer `version` and a canonical Base64-encoded random 32-byte `key`, and `OTA_WEBHOOK_PAYLOAD_KEY_VERSION`, the active version. Supply both settings or omit both when successful webhook verification is disabled. Keep old versions in the payload keyring until their envelopes expire or are removed. Payload keys must differ from OTA credential keys. Never put key material in source control.

Version 1 mock prices support INR and require the signed per-room nightly charges, multiplied by quantity, to reconcile exactly to the booking total. Unsupported monetary semantics receive a fixed manual-review response without creating a receipt, envelope or job. Legacy receipts retain their existing deduplication behavior and are ineligible for payload-based processing. New envelopes expire after at most 30 days. Payload deletion on successful future processing, automatic purging and the initial 90-day receipt deduplication retention target remain follow-up work.

### Phase 8G.4.2 Stage 2 authenticated reservation snapshots

New eligible mock deliveries write a version-2 envelope with the normalized reservation event and server-derived provenance. Revisions are canonical decimal strings. The write transaction locks and rechecks the account, tenant, provider, property mapping and applicable catalog rows before committing the receipt, encrypted envelope and typed inbound job association together. Verification still precedes receipt lookup, and an exact retry does not rewrite a stored envelope.

An active property mapping must match the authenticated property's external ID. For each signed room, a missing room mapping is recorded as null. An omitted rate plan has no rate-plan evidence, while a supplied but unmapped rate plan keeps its external ID and a null mapping. Existing mapping evidence carries its status, target IDs and target revisions, including for inactive targets. A relevant revision change during authentication rejects the write even when the underlying values were restored.

Version-1 envelopes keep their original decryption contract and are excluded from future automatic processing. Receipts without envelopes participate only in authenticated deduplication. Production adapter registration is unchanged and Stage 2 starts no inbound worker.

The Stage 2 mapping revision ledger keys each room or rate-plan identity by tenant, property, account, mapping kind, and external ID. Database triggers advance the old and new keys on renames and moves, including cascades. Deleted keys retain their evidence, and zero represents an identity with no recorded changes since the migration. Revisions are written as decimal strings in the authenticated snapshot. Provider identity and eligibility are guarded separately by the account and provider revisions. A restricted runtime role needs SELECT on the ledger. Mapping writers reach the ledger through the trigger and need no direct ledger write grants.

Ingress accepts at most 262,144 request bytes, including whitespace and ignored fields. Compact normalized JSON can add 41 bytes for `schemaVersion` and an omitted `externalEventId` represented as null. Each of the 50 permitted room entries can carry room and rate-plan evidence. A maximum entry is 1,666 UTF-8 bytes, including two 150-code-unit external identifiers at up to 450 bytes each, UUIDs, 19-digit revisions, status strings, and booleans. All entries, their separators, the account, tenant, provider and property evidence, and the V2 JSON framing total at most 84,464 bytes. Adapter IDs and versions are limited to 64 and 32 ASCII bytes respectively. The upper bound is therefore 346,649 bytes of plaintext or ciphertext. AES-GCM stores its separate 12-byte nonce and 16-byte authentication tag, for at most 346,677 binary envelope bytes before metadata. V1 keeps its 262,144-byte ciphertext limit and original AAD.

Ingress reads only signed catalog keys under its initial repeatable-read snapshot. Its write transaction first locks the scoped account row. This is its only explicit row-lock acquisition that waits, and it has a lock timeout. It then uses PostgreSQL `FOR SHARE NOWAIT` on eligibility, property mapping and referenced catalog/mapping rows. It tries the signed identities' transaction-scoped advisory guards last and in lock-ID order, then rechecks provenance before writing. A conflicting row lock or identity guard aborts the ingress transaction with a fixed retryable 503. A confirmed revision mismatch returns the existing fixed unauthorized response. The no-wait locks let a direct parent delete finish its cascade even when ingress already locked the account. They also let a direct mapping transaction hold one identity guard while modifying another row without forming a wait cycle with ingress. The remaining inserts reference the already locked scope and the receipt created by that same transaction.

Property, room and rate-plan mapping APIs first take `FOR KEY SHARE NOWAIT` on the tenant and then the property, followed by the scoped account row lock before mapping DML. Account settings use this protocol when changing a mapping. Account creation takes the same parent locks before inserting the account. Account-only updates can lock just the account row. The parent locks match the foreign-key checks performed by inserts and are compatible with ingress's shared parent locks. A mapping API cannot wait on a parent delete while holding the account lock. Known lock conflicts, deadlocks and serialization failures roll back the whole transaction and return `503` with `OTA_MAPPING_RETRY`. A client can retry the entire request. Phase 8F's account locking is unchanged.

Direct SQL row changes and cascading actions use the same transactional ledger triggers. Writers can wait for the signed identity guards, and keep them through commit, while ingress never waits for a guard. Direct SQL batches that edit mappings should follow the same tenant, property and account order, locking multiple rows of each kind in sorted ID order before mapping DML. Administrative transactions that delete tenant or property rows should run the parent delete without bundling mapping edits in the same transaction. Arbitrary transactions that take conflicting row locks in opposite orders can still deadlock with each other. PostgreSQL aborts the victim transaction, including its ledger writes.

The webhook E2E suite requires an explicit loopback `DATABASE_URL` for an isolated database named `mint_ota_stage2_<test-id>`. Use 8 to 32 lowercase hexadecimal digits for the test ID. The optional prefixes `fix_`, `lockfix_`, `mappingfix_`, and `test_` are accepted before the ID. The suite verifies `current_database()` before initializing the app and reports only the confirmed database name.

### Phase 8G.4.2 Stage 3A synthetic inbound bootstrap

`pnpm --filter @mint/api run worker:inbound:synthetic` starts the test-only entrypoint, verifies the isolated fixture, briefly initializes a separate Nest application context, and exits. The default invocation exits disabled before loading Prisma. Neither the API nor the outbound worker starts this process. The production build excludes the entrypoint and the synthetic worker module.

Supply these settings directly in the process environment for a synthetic test run.

- `NODE_ENV=test` and `MINT_OTA_INBOUND_MODE=synthetic`.
- `MINT_OTA_INBOUND_DATABASE_URL` pointing to loopback with an explicit port and a database named `mint_ota_stage3_<test-id>`, where the ID is 8 to 32 lowercase hexadecimal digits. Use the matching `mint_ota_stage3_probe_<test-id>` PostgreSQL login. The URL accepts an optional `schema=public` parameter.
- `MINT_OTA_INBOUND_FIXTURE_MARKER`, a 64-character lowercase hexadecimal token provisioned by the fixture, and `MINT_OTA_INBOUND_FIXTURE_SCOPES_JSON`, an array of 1 to 64 distinct `tenantId`, `propertyId`, `accountId` UUID tuples approved for that marker.
- `MINT_OTA_INBOUND_PAYLOAD_KEY_VERSION` and `MINT_OTA_INBOUND_PAYLOAD_KEYS_JSON`, an isolated synthetic webhook payload keyring using the existing versioned key format.

The fixture stores the marker digest and approved scopes in `mint_inbound_fixture.allowed_scopes`. It grants the probe role database `CONNECT`, fixture schema `USAGE`, and `SELECT` on that table. The worker reads the supported generated Prisma layout as data and passes only the required metadata and explicit URL to Prisma's library runtime. It skips the package wrappers and generated JavaScript, and supplies the snapshot schema's Prisma enums from the same data. An unsupported import graph fails before the runtime starts. The worker validates the database, role, marker and requested scopes in a read-only transaction before importing Nest and creating providers. It cannot provision or modify the fixture. Its context has PostgreSQL and the snapshot verifier without Redis, BullMQ, or OTA adapter registration. Stage 3A has no poller, claims, leases, or event processing.

To include the PostgreSQL cases in `inbound-worker-bootstrap.e2e-spec.ts`, supply `MINT_OTA_STAGE3_TEST_ADMIN_DATABASE_URL` for a verified isolated Stage 3 database. Only the test fixture reads that URL. The worker receives the restricted probe credentials instead.

### Remaining Phase 8 work (proposed subphases)

- **8F** — BullMQ outbound sync queues and workers (Redis job data limited to ids), triggers from inventory/rate changes, per-account serialization (BullMQ groups are a Pro feature; the open-source alternative must be chosen). 8F must satisfy the mandatory requirements below.
- **8G** — webhook receivers and reservation polling/ingestion.
- **8H** — connection testing, sync-log and health APIs/UI.
- **Later** — real adapters per provider or connectivity partner, only from authorized specifications and sandbox access, plus per-account route selection.

### Mandatory requirements before Phase 8F enables synchronization

These are not implemented in 8E and are preconditions for any 8F queue or worker:

1. **Stored pricing approval:** before every rate push, verify an actual stored approval record (tenant, property, room type, rate plan, date and approved amount) instead of a caller-supplied status, re-check it inside the worker immediately before `pushRates`, and make the intent part of every rate job.
2. **Trusted tenant scope:** derive `tenantId`/`propertyId`/`accountId` only from the authenticated request context or from the stored `ota_sync_jobs` row — never from request bodies or queue payloads.
3. **Backoff on claim:** `startAttempt` (or the worker's selection) must only claim jobs whose `nextAttemptAt` is due.
4. **Crash recovery:** jobs left `RUNNING` by a crashed worker must be recovered through a safe lease (lease owner and expiry, guarded re-queue that cannot double-run an attempt).
5. **Attempt limits:** validate attempt limits wherever jobs are created or claimed (`recordJob` already enforces 1–10).
6. **Sandbox isolation:** `SANDBOX_ONLY` adapters must be unusable against production accounts (environment and account-level gating).
7. **Credential disposal:** every worker path that opens credentials must dispose the handle in a `finally` block.
