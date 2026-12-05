import { OtaProviderCode } from '@prisma/client';
import { createProductionAdapters } from './providers';
import { describeAdapterContract } from './testing/adapter-contract';
import { MockOtaAdapter } from './testing/mock-ota.adapter';

for (const adapter of createProductionAdapters()) {
  describeAdapterContract(adapter.descriptor.adapterId, () => adapter);
}

describeAdapterContract('mock.test (all capabilities)', () =>
  new MockOtaAdapter({
    capabilities: ['connectionTest', 'availabilityPush', 'ratePush', 'reservationPull', 'webhookIngest', 'catalogFetch'],
  }), { allowTestOnlyAdapters: true });

describeAdapterContract(
  'mock.partner (connectivity partner, failing)',
  () =>
    new MockOtaAdapter({
      adapterId: 'mock.partner',
      route: 'CONNECTIVITY_PARTNER',
      providers: [OtaProviderCode.AGODA, OtaProviderCode.EXPEDIA],
    })
      .script('connectionTest', { kind: 'FAIL', category: 'AUTH' })
      .script('availabilityPush', { kind: 'THROW_UNEXPECTED' }),
  { allowTestOnlyAdapters: true },
);

describe('production adapter set', () => {
  it('has one separate placeholder per catalog provider, all NOT_IMPLEMENTED with no hosts or capabilities', () => {
    const adapters = createProductionAdapters();
    const providers = adapters.flatMap((a) => a.descriptor.providers).sort();
    expect(providers).toEqual(Object.values(OtaProviderCode).sort());
    expect(new Set(adapters.map((a) => a.constructor.name)).size).toBe(adapters.length);
    for (const a of adapters) {
      expect(a.descriptor.integrationStatus).toBe('NOT_IMPLEMENTED');
      expect(a.descriptor.allowedHosts).toEqual([]);
      expect(a.descriptor.capabilities).toEqual({});
      expect(a.capabilities).toEqual({});
      expect(a.descriptor.route).toBe('DIRECT');
    }
  });
});
