// TEST-ONLY. Reusable contract every OTA adapter must satisfy. Excluded from the
// production build. Runs entirely offline: the context's transport records and
// refuses requests, so a passing contract proves nothing about a real provider.

import { OtaProviderCode } from '@prisma/client';
import { CredentialHandle } from '../core/credential-handle';
import { OtaHttpRequest, OtaHttpResponse, OtaHttpTransport } from '../core/http-transport';
import { OtaAdapterError, runAdapterCall } from '../core/ota-adapter-error';
import { AdapterContext, CAPABILITY_NAMES, OtaChannelAdapter } from '../core/ota-channel-adapter';
import { OtaAdapterRegistry } from '../ota-adapter-registry';

export const CONTRACT_SECRET = 'contract-secret-value-must-not-leak';

export class RefusingRecordingTransport implements OtaHttpTransport {
  readonly urls: string[] = [];
  async send(request: OtaHttpRequest): Promise<OtaHttpResponse> {
    this.urls.push(request.url);
    throw new OtaAdapterError('NOT_CONFIGURED', 'Network disabled in contract tests', { code: 'OTA_NETWORK_DISABLED' });
  }
}

export function contractContext(provider: OtaProviderCode, transport: OtaHttpTransport): AdapterContext {
  return {
    tenantId: 'contract-tenant',
    propertyId: 'contract-property',
    accountId: 'contract-account',
    providerCode: provider,
    externalPropertyId: 'EXT-CONTRACT',
    correlationId: 'contract-correlation',
    credentials: new CredentialHandle({ apiKey: CONTRACT_SECRET }),
    transport,
  };
}

/** Exercises every implemented capability once with minimal valid input. */
async function exerciseAll(adapter: OtaChannelAdapter, ctx: AdapterContext) {
  const c = adapter.capabilities;
  const outcomes = [];
  if (c.connectionTest) outcomes.push(await runAdapterCall(() => c.connectionTest!.testConnection(ctx)));
  if (c.availabilityPush) {
    outcomes.push(
      await runAdapterCall(() =>
        c.availabilityPush!.pushAvailability(ctx, [
          { externalRoomId: 'R1', date: '2027-01-01', availableRooms: 1, stopSell: false, minStay: 1, maxStay: null },
        ]),
      ),
    );
  }
  if (c.ratePush) {
    outcomes.push(
      await runAdapterCall(() =>
        c.ratePush!.pushRates(ctx, [
          { externalRoomId: 'R1', externalRatePlanId: 'P1', date: '2027-01-01', amount: '100.00', currency: 'INR' },
        ]),
      ),
    );
  }
  if (c.reservationPull) {
    outcomes.push(
      await runAdapterCall(() =>
        c.reservationPull!.pullReservations(ctx, { from: new Date('2027-01-01'), to: new Date('2027-01-02') }),
      ),
    );
  }
  if (c.catalogFetch) outcomes.push(await runAdapterCall(() => c.catalogFetch!.fetchCatalog(ctx)));
  return outcomes;
}

export function describeAdapterContract(
  name: string,
  factory: () => OtaChannelAdapter,
  options: { allowTestOnlyAdapters?: boolean } = {},
): void {
  describe(`OTA adapter contract: ${name}`, () => {
    it('has a descriptor the registry accepts', () => {
      expect(() => OtaAdapterRegistry.validate(factory(), options)).not.toThrow();
    });

    it('declares exactly the capabilities it implements, and requireCapability agrees', () => {
      const adapter = factory();
      const registry = new OtaAdapterRegistry([adapter], options);
      for (const cap of CAPABILITY_NAMES) {
        const declared = Boolean(adapter.descriptor.capabilities[cap]);
        if (declared) {
          expect(registry.requireCapability(adapter, cap)).toBeDefined();
        } else {
          expect(() => registry.requireCapability(adapter, cap)).toThrow(
            expect.objectContaining({ code: 'OTA_CAPABILITY_NOT_SUPPORTED', category: 'UNSUPPORTED' }),
          );
        }
      }
    });

    it('NOT_IMPLEMENTED adapters expose nothing and can never report success', () => {
      const adapter = factory();
      if (adapter.descriptor.integrationStatus !== 'NOT_IMPLEMENTED') return;
      expect(Object.keys(adapter.capabilities)).toEqual([]);
      expect(Object.keys(adapter.descriptor.capabilities)).toEqual([]);
      expect(adapter.descriptor.allowedHosts).toEqual([]);
    });

    it('only uses the injected transport, never leaks credentials, and fails with classified errors', async () => {
      const adapter = factory();
      const transport = new RefusingRecordingTransport();
      const ctx = contractContext(adapter.descriptor.providers[0], transport);
      const outcomes = await exerciseAll(adapter, ctx);
      for (const outcome of outcomes) {
        const rendered = JSON.stringify(outcome.ok ? outcome.value : { message: outcome.error.message, code: outcome.error.code });
        expect(rendered).not.toContain(CONTRACT_SECRET);
        if (!outcome.ok) expect(outcome.error).toBeInstanceOf(OtaAdapterError);
      }
      // Any request an adapter made went through ctx.transport to an allowlisted host.
      const allowed = adapter.descriptor.allowedHosts.map((h) => new URL(h).host);
      for (const url of transport.urls) {
        expect(allowed).toContain(new URL(url).host);
      }
    });
  });
}
