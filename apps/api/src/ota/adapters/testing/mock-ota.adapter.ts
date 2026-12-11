// TEST-ONLY. Excluded from the production build (tsconfig.build.json) and refused by
// OtaAdapterRegistry unless `allowTestOnlyAdapters` is set, which only tests do.
// Everything it returns is simulated: it never contacts a provider and its results
// must never be presented as real provider responses.

import { createHmac, timingSafeEqual } from 'node:crypto';
import { OtaProviderCode, Prisma } from '@prisma/client';
import { z } from 'zod';
import {
  ADAPTER_DESCRIPTOR_SCHEMA_VERSION,
  AdapterContext,
  AdapterDescriptor,
  CapabilityImplementations,
  CapabilityName,
  ConnectivityRoute,
  OtaChannelAdapter,
} from '../core/ota-channel-adapter';
import {
  normalizedWebhookEventSchema, webhookRoomSchema, WEBHOOK_MAX_ROOM_QUANTITY, WEBHOOK_SNAPSHOT_VERSION, WebhookPricingReview,
} from '../core/normalized-webhook-event';
import { OtaAdapterError, OtaAdapterErrorCategory } from '../core/ota-adapter-error';
import {
  AvailabilityUpdate,
  ConnectionTestResult,
  PushResult,
  RateUpdate,
  ReservationPullResult,
} from '../core/normalized-types';
import { scanJsonMembers } from './json-duplicate-members';

const receiptFields = z.object({
  externalPropertyId: z.string(),
  externalEventId: z.string().optional(),
  eventType: z.enum(['NEW', 'MODIFY', 'CANCEL']),
  provider: z.nativeEnum(OtaProviderCode).optional(),
});
const receiptFieldNames = Object.keys(receiptFields.shape);

const orderingFields = z.object({ scheme: z.string(), value: z.string() });
const snapshotFields = z.object({
  externalReservationId: z.string(),
  ordering: orderingFields.optional(),
});
const stayFields = z.object({
  checkInDate: z.string(),
  checkOutDate: z.string(),
  currency: z.string(),
  totalAmount: z.string(),
  rooms: z.array(webhookRoomSchema.strip()).max(50),
});

// The mock wire contract explicitly permits these nonpricing fields, which
// are discarded when building the snapshot. Unknown fields require review.
const ignoredText = z.string().optional();
const cancelWire = z.object({
  ...receiptFields.shape,
  ...snapshotFields.shape,
  ordering: orderingFields.extend({ extra: ignoredText }).strict().optional(),
  tenantId: ignoredText,
  propertyId: ignoredText,
  accountId: ignoredText,
  guestEmail: ignoredText,
  guestName: ignoredText,
  notes: ignoredText,
}).strict();
const stayWire = cancelWire.extend({
  ...stayFields.shape,
  priceBasis: z.literal('nightly-total'),
  rooms: z.array(webhookRoomSchema.extend({ guestPhone: ignoredText, paymentCard: ignoredText })).max(50),
});

function isSupportedQuantity(token: string): boolean {
  const quantity = new Prisma.Decimal(token);
  return quantity.isInteger() && quantity.gte(1) && quantity.lte(WEBHOOK_MAX_ROOM_QUANTITY);
}

/** Scripted behaviour for the next call of a capability. */
export type MockBehaviour =
  | { kind: 'SUCCESS' }
  /** Indexes listed here are rejected; the rest accepted. */
  | { kind: 'PARTIAL'; rejectIndexes: number[] }
  | { kind: 'FAIL'; category: OtaAdapterErrorCategory; code?: string; retryAfterMs?: number }
  /** Throws a non-adapter error, to exercise classification. */
  | { kind: 'THROW_UNEXPECTED' };

/** What the mock recorded about a call: identifiers and counts only, never values. */
export interface MockCallRecord {
  capability: CapabilityName;
  tenantId: string;
  propertyId: string;
  accountId: string;
  itemCount: number;
}

export interface MockOtaAdapterOptions {
  adapterId?: string;
  providers?: OtaProviderCode[];
  route?: ConnectivityRoute;
  partnerKey?: string | null;
  /** Capabilities to expose; defaults to connection test + availability + rates + reservation pull. */
  capabilities?: CapabilityName[];
}

const DEFAULT_CAPABILITIES: CapabilityName[] = ['connectionTest', 'availabilityPush', 'ratePush', 'reservationPull'];

export class MockOtaAdapter implements OtaChannelAdapter {
  readonly descriptor: AdapterDescriptor;
  readonly capabilities: Readonly<Partial<CapabilityImplementations>>;
  readonly calls: MockCallRecord[] = [];
  private readonly scripts = new Map<CapabilityName, MockBehaviour[]>();

  constructor(options: MockOtaAdapterOptions = {}) {
    const route = options.route ?? 'DIRECT';
    const enabled = options.capabilities ?? DEFAULT_CAPABILITIES;
    this.descriptor = {
      descriptorSchemaVersion: ADAPTER_DESCRIPTOR_SCHEMA_VERSION,
      adapterId: options.adapterId ?? 'mock.test',
      adapterVersion: '0.0.0',
      route,
      partnerKey: options.partnerKey ?? (route === 'DIRECT' ? null : 'mock-partner'),
      providers: options.providers ?? [OtaProviderCode.BOOKING_COM],
      displayName: 'Mock OTA adapter (simulated, test-only)',
      integrationStatus: 'TEST_ONLY',
      capabilities: Object.fromEntries(enabled.map((c) => [c, {}])),
      allowedHosts: [],
      notes: 'Simulated responses for automated tests. Never a real provider response.',
    };

    const all: CapabilityImplementations = {
      connectionTest: {
        testConnection: async (ctx) => this.connection(ctx),
      },
      availabilityPush: {
        pushAvailability: async (ctx, updates) => this.push('availabilityPush', ctx, updates),
      },
      ratePush: {
        pushRates: async (ctx, updates) => this.push('ratePush', ctx, updates),
      },
      reservationPull: {
        pullReservations: async (ctx) => this.pull(ctx),
      },
      webhookIngest: {
        verifyWebhook: async (request, credentials) => {
          const secret = credentials.getString('mockWebhookSecret');
          const signature = request.headers['x-mock-webhook-signature'];
          if (!secret || !signature || !/^[a-f0-9]{64}$/.test(signature)) return false;
          const expected = createHmac('sha256', secret).update(request.rawBody).digest();
          return timingSafeEqual(expected, Buffer.from(signature, 'hex'));
        },
        parseWebhook: async (request) => {
          const json = new TextDecoder('utf-8', { fatal: true }).decode(request.rawBody);
          const scanned = scanJsonMembers(json, receiptFieldNames);
          const parsed = receiptFields.parse(scanned.identity);
          if (parsed.provider && !this.descriptor.providers.includes(parsed.provider)) {
            throw new Error('Mock webhook provider mismatch');
          }
          const { externalPropertyId, externalEventId, eventType } = parsed;
          const identity = { externalPropertyId, externalEventId: externalEventId ?? null, eventType };
          return {
            identity,
            normalize: () => {
              if (scanned.duplicateMembers) throw new WebhookPricingReview();
              if (!scanned.rooms.every(({ quantity }) => quantity !== null && isSupportedQuantity(quantity))) {
                throw new WebhookPricingReview();
              }
              // All room quantities are now known to be exactly representable as JS numbers.
              const payload: unknown = JSON.parse(json);
              const wire = (identity.eventType === 'CANCEL' ? cancelWire : stayWire).safeParse(payload);
              if (!wire.success) {
                if (wire.error.issues.some(({ code, path }) => code === 'unrecognized_keys' || path[0] === 'priceBasis' ||
                  (path[0] === 'rooms' && path[2] === 'quantity'))) {
                  throw new WebhookPricingReview();
                }
                throw wire.error;
              }
              const base = { ...identity, ...snapshotFields.parse(wire.data), schemaVersion: WEBHOOK_SNAPSHOT_VERSION };
              if (identity.eventType === 'CANCEL') return normalizedWebhookEventSchema.parse(base);
              return normalizedWebhookEventSchema.parse({ ...base, ...stayFields.parse(wire.data) });
            },
          };
        },
      },
      catalogFetch: {
        fetchCatalog: async (ctx) => {
          this.record('catalogFetch', ctx, 0);
          this.next('catalogFetch');
          return { externalPropertyId: ctx.externalPropertyId, rooms: [] };
        },
      },
    };
    this.capabilities = Object.fromEntries(enabled.map((c) => [c, all[c]])) as Partial<CapabilityImplementations>;
  }

  /** Queue behaviours for the next calls of a capability (default: SUCCESS). */
  script(capability: CapabilityName, ...behaviours: MockBehaviour[]): this {
    this.scripts.set(capability, [...(this.scripts.get(capability) ?? []), ...behaviours]);
    return this;
  }

  private next(capability: CapabilityName): MockBehaviour {
    const behaviour = this.scripts.get(capability)?.shift() ?? { kind: 'SUCCESS' };
    if (behaviour.kind === 'FAIL') {
      throw new OtaAdapterError(behaviour.category, `Simulated ${behaviour.category} failure`, {
        code: behaviour.code ?? `MOCK_${behaviour.category}`,
        retryAfterMs: behaviour.retryAfterMs,
      });
    }
    if (behaviour.kind === 'THROW_UNEXPECTED') {
      throw new Error('Simulated unexpected failure');
    }
    return behaviour;
  }

  private record(capability: CapabilityName, ctx: AdapterContext, itemCount: number) {
    this.calls.push({
      capability,
      tenantId: ctx.tenantId,
      propertyId: ctx.propertyId,
      accountId: ctx.accountId,
      itemCount,
    });
  }

  private async connection(ctx: AdapterContext): Promise<ConnectionTestResult> {
    this.record('connectionTest', ctx, 0);
    this.next('connectionTest');
    return { outcome: 'OK', checkedAt: new Date(), providerReference: 'SIMULATED' };
  }

  private async push(
    capability: 'availabilityPush' | 'ratePush',
    ctx: AdapterContext,
    updates: readonly (AvailabilityUpdate | RateUpdate)[],
  ): Promise<PushResult> {
    this.record(capability, ctx, updates.length);
    const behaviour = this.next(capability);
    const rejected = new Set(behaviour.kind === 'PARTIAL' ? behaviour.rejectIndexes : []);
    return {
      providerReference: 'SIMULATED',
      items: updates.map((_, index) =>
        rejected.has(index)
          ? { index, outcome: 'REJECTED' as const, errorCode: 'MOCK_ITEM_REJECTED' }
          : { index, outcome: 'ACCEPTED' as const },
      ),
    };
  }

  private async pull(ctx: AdapterContext): Promise<ReservationPullResult> {
    this.record('reservationPull', ctx, 0);
    this.next('reservationPull');
    return { events: [] };
  }
}
