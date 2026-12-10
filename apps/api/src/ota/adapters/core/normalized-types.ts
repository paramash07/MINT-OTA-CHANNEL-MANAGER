// Provider-independent data exchanged with OTA adapters (Phase 8E).
//
// These types are the only shapes shared business logic and adapters agree on.
// Provider wire formats (XML/JSON/SDK types) must never leave a provider folder.

/** Calendar date in the property's local time zone, formatted `YYYY-MM-DD`. */
export type LocalDate = string;

/** Restrictions MINT actually stores (`inventory_days`). CTA/CTD are not modelled. */
export type RestrictionKind = 'STOP_SELL' | 'MIN_STAY' | 'MAX_STAY';

/** Full-state availability for one external room on one date (retry-safe, not a delta). */
export interface AvailabilityUpdate {
  externalRoomId: string;
  date: LocalDate;
  availableRooms: number;
  stopSell: boolean;
  minStay: number;
  maxStay: number | null;
}

/** Full-state price for one external room + rate plan on one date. */
export interface RateUpdate {
  externalRoomId: string;
  externalRatePlanId: string;
  date: LocalDate;
  /** Decimal string exactly as stored in MINT; never a float. No currency conversion is done. */
  amount: string;
  /** ISO 4217 code. */
  currency: string;
}

export type ItemOutcome = 'ACCEPTED' | 'REJECTED';

export interface PushItemResult {
  /** Index of the item in the submitted batch. */
  index: number;
  outcome: ItemOutcome;
  /** Present when rejected; already classified and redacted. */
  errorCode?: string;
}

/**
 * Per-item result. Providers may accept a batch partially; whether a given provider
 * does is unknown until its authorized specification is available, so the shape
 * supports both.
 */
export interface PushResult {
  items: PushItemResult[];
  /** Opaque provider reference for the request, if the provider returns one. */
  providerReference?: string;
}

export type ConnectionTestOutcome =
  | 'OK'
  | 'AUTH_FAILED'
  | 'UNREACHABLE'
  | 'NOT_SUPPORTED'
  | 'NOT_CONFIGURED';

/**
 * Result of a connection test. Only an `OK` produced by a real, certified adapter from a
 * real provider response may ever be treated as a verified connection.
 */
export interface ConnectionTestResult {
  outcome: ConnectionTestOutcome;
  checkedAt: Date;
  providerReference?: string;
  errorCode?: string;
}

export interface ReservationPullWindow {
  from: Date;
  to: Date;
}

export type NormalizedReservationEventType = 'NEW' | 'MODIFY' | 'CANCEL';

export interface NormalizedReservationRoom {
  externalRoomId: string;
  externalRatePlanId: string | null;
  quantity: number;
  adults: number;
  children: number;
  /** Nightly amounts as decimal strings keyed by local date. */
  nightlyAmounts: Record<LocalDate, string>;
}

/**
 * Parsed reservation event. Adapters only parse; resolving mappings and writing
 * reservations is the job of the (proposed Phase 8G) ingestion service.
 * Guest fields are PII: they must never be written to sync history or logs.
 */
export interface NormalizedReservationEvent {
  externalEventId: string | null;
  externalReservationId: string;
  eventType: NormalizedReservationEventType;
  /** Provider event version or timestamp used for ordering, if available. */
  eventVersion: string | null;
  checkInDate: LocalDate;
  checkOutDate: LocalDate;
  rooms: NormalizedReservationRoom[];
  totalAmount: string;
  currency: string;
  bookedAt: Date | null;
  guest: {
    name: string | null;
    email: string | null;
    phone: string | null;
  };
}

export interface ReservationPullResult {
  events: NormalizedReservationEvent[];
  /** Opaque continuation token if the provider paginates. */
  nextCursor?: string;
}

/** Minimal identity and type extracted from an authenticated reservation webhook. */
export interface NormalizedWebhookEvent {
  externalPropertyId: string;
  externalEventId: string | null;
  eventType: NormalizedReservationEventType;
}

export interface WebhookRequest {
  headers: Readonly<Record<string, string>>;
  rawBody: Buffer;
}

export interface CatalogRoom {
  externalRoomId: string;
  name: string | null;
  ratePlans: { externalRatePlanId: string; name: string | null }[];
}

export interface CatalogResult {
  externalPropertyId: string;
  rooms: CatalogRoom[];
}
