import { OtaProviderCode } from '@prisma/client';
import { CredentialHandle } from './credential-handle';
import { OtaHttpTransport } from './http-transport';
import { ParsedWebhookDelivery } from './normalized-webhook-event';
import {
  AvailabilityUpdate,
  CatalogResult,
  ConnectionTestResult,
  PushResult,
  RateUpdate,
  ReservationPullResult,
  ReservationPullWindow,
  RestrictionKind,
  WebhookRequest,
} from './normalized-types';

// Capability-based OTA adapter contract (Phase 8E).
//
// OTAs do not share identical capabilities, so an adapter implements only the
// capabilities it declares. Callers must obtain a capability through the registry
// (`requireCapability`), which fails with a typed error when it is not declared.

// ---------------------------------------------------------------------------
// Connectivity route & descriptor
// ---------------------------------------------------------------------------

/**
 * Hybrid strategy: an adapter either talks to one OTA directly, or to an authorized
 * connectivity partner that may cover several OTAs. Shared business logic never
 * depends on which route is used.
 */
export type ConnectivityRoute = 'DIRECT' | 'CONNECTIVITY_PARTNER';

/**
 * - NOT_IMPLEMENTED: placeholder; no provider specification or access yet.
 * - SANDBOX_ONLY: built against an authorized sandbox; not certified for production.
 * - CERTIFIED: certified by the provider for production traffic.
 * - TEST_ONLY: in-repo test double; never registrable outside tests.
 */
export type IntegrationStatus = 'NOT_IMPLEMENTED' | 'SANDBOX_ONLY' | 'CERTIFIED' | 'TEST_ONLY';

export type CapabilityName =
  | 'connectionTest'
  | 'availabilityPush'
  | 'ratePush'
  | 'reservationPull'
  | 'webhookIngest'
  | 'catalogFetch';

export const CAPABILITY_NAMES: readonly CapabilityName[] = [
  'connectionTest',
  'availabilityPush',
  'ratePush',
  'reservationPull',
  'webhookIngest',
  'catalogFetch',
];

/** Declared limits/options for a capability, taken from the provider's authorized spec. */
export interface CapabilityDeclaration {
  /** Restrictions the provider accepts with availability (availabilityPush only). */
  restrictions?: readonly RestrictionKind[];
  /** Maximum items per request, if the provider documents one. */
  maxBatchSize?: number;
}

/** Bump when the descriptor shape changes. */
export const ADAPTER_DESCRIPTOR_SCHEMA_VERSION = 1;

export interface AdapterDescriptor {
  descriptorSchemaVersion: typeof ADAPTER_DESCRIPTOR_SCHEMA_VERSION;
  /** Stable, unique id, e.g. `booking-com.direct`. */
  adapterId: string;
  /** Semantic version of the adapter implementation. */
  adapterVersion: string;
  route: ConnectivityRoute;
  /** Partner identifier for CONNECTIVITY_PARTNER adapters; null for DIRECT. */
  partnerKey: string | null;
  /** OTAs served: exactly one for DIRECT, one or more for CONNECTIVITY_PARTNER. */
  providers: readonly OtaProviderCode[];
  displayName: string;
  integrationStatus: IntegrationStatus;
  /** Exactly the capabilities this adapter implements. */
  capabilities: Readonly<Partial<Record<CapabilityName, CapabilityDeclaration>>>;
  /** Exact HTTPS origins the adapter may call. Empty until an authorized spec defines them. */
  allowedHosts: readonly string[];
  /** Short provenance note (e.g. which authorized specification version). */
  notes: string;
}

// ---------------------------------------------------------------------------
// Execution context
// ---------------------------------------------------------------------------

/**
 * Everything an adapter call may use. Identity fields are resolved server-side from
 * stored records (never from request input); adapters get no database access.
 */
export interface AdapterContext {
  tenantId: string;
  propertyId: string;
  accountId: string;
  providerCode: OtaProviderCode;
  externalPropertyId: string;
  correlationId: string;
  credentials: CredentialHandle;
  transport: OtaHttpTransport;
  signal?: AbortSignal;
}

// ---------------------------------------------------------------------------
// Capabilities
// ---------------------------------------------------------------------------

export interface ConnectionTestCapability {
  testConnection(ctx: AdapterContext): Promise<ConnectionTestResult>;
}

export interface AvailabilityPushCapability {
  pushAvailability(ctx: AdapterContext, updates: readonly AvailabilityUpdate[]): Promise<PushResult>;
}

export interface RatePushCapability {
  pushRates(ctx: AdapterContext, updates: readonly RateUpdate[]): Promise<PushResult>;
}

export interface ReservationPullCapability {
  pullReservations(ctx: AdapterContext, window: ReservationPullWindow, cursor?: string): Promise<ReservationPullResult>;
}

export interface WebhookIngestCapability {
  /** Must verify authenticity before anything is parsed. */
  verifyWebhook(request: WebhookRequest, credentials: CredentialHandle): Promise<boolean>;
  parseWebhook(request: WebhookRequest): Promise<ParsedWebhookDelivery>;
}

export interface CatalogFetchCapability {
  fetchCatalog(ctx: AdapterContext): Promise<CatalogResult>;
}

export interface CapabilityImplementations {
  connectionTest: ConnectionTestCapability;
  availabilityPush: AvailabilityPushCapability;
  ratePush: RatePushCapability;
  reservationPull: ReservationPullCapability;
  webhookIngest: WebhookIngestCapability;
  catalogFetch: CatalogFetchCapability;
}

export interface OtaChannelAdapter {
  readonly descriptor: AdapterDescriptor;
  readonly capabilities: Readonly<Partial<CapabilityImplementations>>;
}
