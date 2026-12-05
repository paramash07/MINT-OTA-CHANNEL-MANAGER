import { OtaProviderCode } from '@prisma/client';
import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative, sep } from 'path';
import { OtaAdapterError } from './core/ota-adapter-error';
import { OtaChannelAdapter } from './core/ota-channel-adapter';
import { OtaAdapterRegistry } from './ota-adapter-registry';
import { createProductionAdapters } from './providers';
import { BookingComAdapter } from './providers/booking-com/booking-com.adapter';
import { MockOtaAdapter } from './testing/mock-ota.adapter';

const TEST = { allowTestOnlyAdapters: true };

function withDescriptor(base: OtaChannelAdapter, patch: Record<string, unknown>): OtaChannelAdapter {
  return { descriptor: { ...base.descriptor, ...patch } as never, capabilities: base.capabilities };
}

describe('OtaAdapterRegistry', () => {
  it('registers the six production placeholders', () => {
    const registry = new OtaAdapterRegistry(createProductionAdapters());
    expect(registry.list().map((d) => d.adapterId).sort()).toEqual([
      'agoda.direct',
      'airbnb.direct',
      'booking-com.direct',
      'expedia.direct',
      'goibibo.direct',
      'makemytrip.direct',
    ]);
    const booking = registry.resolve(OtaProviderCode.BOOKING_COM);
    expect(booking.descriptor.adapterId).toBe('booking-com.direct');
    expect(() => registry.requireCapability(booking, 'ratePush')).toThrow(OtaAdapterError);
  });

  it('refuses TEST_ONLY adapters unless explicitly allowed (production never allows)', () => {
    expect(() => new OtaAdapterRegistry([new MockOtaAdapter()])).toThrow(/TEST_ONLY/);
    expect(() => new OtaAdapterRegistry([new MockOtaAdapter()], TEST)).not.toThrow();
  });

  it('rejects malformed descriptors', () => {
    const base = new BookingComAdapter();
    const cases: Record<string, unknown>[] = [
      { adapterId: 'Bad Id' },
      { adapterVersion: '1' },
      { descriptorSchemaVersion: 2 },
      { providers: [] },
      { providers: ['NOT_A_PROVIDER'] },
      { providers: [OtaProviderCode.AGODA, OtaProviderCode.EXPEDIA] }, // DIRECT with 2 providers
      { partnerKey: 'x' }, // DIRECT with partner key
      { route: 'CONNECTIVITY_PARTNER', partnerKey: null },
      { allowedHosts: ['https://api.partner.test'] }, // NOT_IMPLEMENTED with hosts
      { allowedHosts: ['http://insecure.test'], integrationStatus: 'SANDBOX_ONLY' },
      { capabilities: { ratePush: {} } }, // declared but not implemented
      { integrationStatus: 'LIVE' },
    ];
    for (const patch of cases) {
      expect(() => new OtaAdapterRegistry([withDescriptor(base, patch)])).toThrow(/Invalid OTA adapter descriptor/);
    }
  });

  it('rejects implemented-but-undeclared capabilities and duplicate ids', () => {
    const mock = new MockOtaAdapter();
    const undeclared = { descriptor: { ...mock.descriptor, capabilities: {} }, capabilities: mock.capabilities };
    expect(() => new OtaAdapterRegistry([undeclared], TEST)).toThrow(/exactly match/);
    expect(() => new OtaAdapterRegistry([new BookingComAdapter(), new BookingComAdapter()])).toThrow(/Duplicate/);
  });

  describe('hybrid routes', () => {
    const partner = () =>
      new MockOtaAdapter({
        adapterId: 'mock.partner',
        route: 'CONNECTIVITY_PARTNER',
        providers: [OtaProviderCode.BOOKING_COM, OtaProviderCode.AGODA],
      });

    it('lets a partner adapter serve several OTAs next to direct adapters', () => {
      const registry = new OtaAdapterRegistry([...createProductionAdapters(), partner()], TEST);
      expect(registry.forProvider(OtaProviderCode.AGODA).map((a) => a.descriptor.adapterId).sort()).toEqual([
        'agoda.direct',
        'mock.partner',
      ]);
      expect(registry.resolve(OtaProviderCode.AGODA, 'mock.partner').descriptor.route).toBe('CONNECTIVITY_PARTNER');
      expect(registry.resolve(OtaProviderCode.AGODA, 'agoda.direct').descriptor.route).toBe('DIRECT');
      // Expedia is only served by its placeholder.
      expect(registry.resolve(OtaProviderCode.EXPEDIA).descriptor.adapterId).toBe('expedia.direct');
    });

    it('requires an explicit adapter id when a provider has several routes', () => {
      const registry = new OtaAdapterRegistry([...createProductionAdapters(), partner()], TEST);
      expect(() => registry.resolve(OtaProviderCode.AGODA)).toThrow(
        expect.objectContaining({ code: 'OTA_ADAPTER_AMBIGUOUS' }),
      );
      expect(() => registry.resolve(OtaProviderCode.EXPEDIA, 'mock.partner')).toThrow(
        expect.objectContaining({ code: 'OTA_ADAPTER_PROVIDER_MISMATCH' }),
      );
      expect(() => registry.get('nope')).toThrow(expect.objectContaining({ code: 'OTA_ADAPTER_NOT_FOUND' }));
      expect(() => new OtaAdapterRegistry([]).resolve(OtaProviderCode.AIRBNB)).toThrow(
        expect.objectContaining({ code: 'OTA_ADAPTER_NOT_FOUND' }),
      );
    });
  });
});

describe('test-only code isolation', () => {
  // Production source must never import the test doubles.
  const srcRoot = join(__dirname, '..', '..');
  function files(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const full = join(dir, name);
      return statSync(full).isDirectory() ? files(full) : [full];
    });
  }

  it('no non-test file under src imports from adapters/testing', () => {
    const offenders = files(srcRoot)
      .filter((f) => f.endsWith('.ts') && !f.endsWith('.spec.ts'))
      .filter((f) => !relative(srcRoot, f).split(sep).includes('testing'))
      .filter((f) => /from ['"][^'"]*\/testing\//.test(readFileSync(f, 'utf8')));
    expect(offenders).toEqual([]);
  });
});
