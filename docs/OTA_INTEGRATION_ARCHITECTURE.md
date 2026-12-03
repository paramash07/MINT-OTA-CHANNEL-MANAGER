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

