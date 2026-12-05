import { OtaProviderCode } from '@prisma/client';
import { HostAllowlist } from './core/http-transport';
import { OtaAdapterError } from './core/ota-adapter-error';
import {
  ADAPTER_DESCRIPTOR_SCHEMA_VERSION,
  AdapterDescriptor,
  CAPABILITY_NAMES,
  CapabilityImplementations,
  CapabilityName,
  OtaChannelAdapter,
} from './core/ota-channel-adapter';

const ADAPTER_ID_PATTERN = /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/;
const SEMVER_PATTERN = /^\d+\.\d+\.\d+$/;
const PROVIDER_CODES = new Set<string>(Object.values(OtaProviderCode));

export interface OtaAdapterRegistryOptions {
  /** Only test modules set this; TEST_ONLY adapters are refused otherwise. */
  allowTestOnlyAdapters?: boolean;
}

/**
 * Registry of OTA adapters keyed by adapter id.
 *
 * Supports the hybrid strategy: one OTA may be served by a DIRECT adapter and by one
 * or more CONNECTIVITY_PARTNER adapters. Callers that need a specific route pass the
 * adapter id; without one, resolution only succeeds when exactly one adapter serves
 * the provider. (Per-account route selection needs a stored choice and is out of
 * Phase 8E scope.)
 */
export class OtaAdapterRegistry {
  private readonly byId = new Map<string, OtaChannelAdapter>();

  constructor(adapters: readonly OtaChannelAdapter[], options: OtaAdapterRegistryOptions = {}) {
    for (const adapter of adapters) {
      OtaAdapterRegistry.validate(adapter, options);
      const id = adapter.descriptor.adapterId;
      if (this.byId.has(id)) {
        throw new Error(`Duplicate OTA adapter id: ${id}`);
      }
      this.byId.set(id, adapter);
    }
  }

  /** Throws when an adapter is malformed or not allowed in this registry. */
  static validate(adapter: OtaChannelAdapter, options: OtaAdapterRegistryOptions = {}): void {
    const d: AdapterDescriptor | undefined = adapter?.descriptor;
    const label = d?.adapterId ?? '<unknown>';
    const fail = (reason: string): never => {
      throw new Error(`Invalid OTA adapter descriptor (${label}): ${reason}`);
    };

    if (!d) fail('missing descriptor');
    if (d.descriptorSchemaVersion !== ADAPTER_DESCRIPTOR_SCHEMA_VERSION) fail('unsupported descriptor schema version');
    if (!ADAPTER_ID_PATTERN.test(d.adapterId)) fail('adapterId must be lowercase dotted/dashed');
    if (!SEMVER_PATTERN.test(d.adapterVersion)) fail('adapterVersion must be MAJOR.MINOR.PATCH');
    if (!d.displayName?.trim()) fail('displayName is required');

    if (!Array.isArray(d.providers) || d.providers.length === 0) fail('at least one provider is required');
    if (new Set(d.providers).size !== d.providers.length) fail('providers must be unique');
    for (const p of d.providers) {
      if (!PROVIDER_CODES.has(p)) fail(`unknown provider ${String(p)}`);
    }

    if (d.route === 'DIRECT') {
      if (d.partnerKey !== null) fail('DIRECT adapters must not have a partnerKey');
      if (d.providers.length !== 1) fail('DIRECT adapters serve exactly one provider');
    } else if (d.route === 'CONNECTIVITY_PARTNER') {
      if (!d.partnerKey || !ADAPTER_ID_PATTERN.test(d.partnerKey)) fail('partner adapters need a partnerKey');
    } else {
      fail('unknown route');
    }

    const declared = Object.keys(d.capabilities ?? {});
    const implemented = Object.keys(adapter.capabilities ?? {});
    for (const name of [...declared, ...implemented]) {
      if (!CAPABILITY_NAMES.includes(name as CapabilityName)) fail(`unknown capability ${name}`);
    }
    if (declared.sort().join(',') !== implemented.sort().join(',')) {
      fail('declared capabilities must exactly match implemented capabilities');
    }

    try {
      new HostAllowlist(d.allowedHosts ?? []);
    } catch {
      fail('allowedHosts must be plain https origins');
    }

    switch (d.integrationStatus) {
      case 'NOT_IMPLEMENTED':
        if (implemented.length > 0) fail('NOT_IMPLEMENTED adapters must not implement capabilities');
        if ((d.allowedHosts ?? []).length > 0) fail('NOT_IMPLEMENTED adapters must not declare hosts');
        break;
      case 'TEST_ONLY':
        if (!options.allowTestOnlyAdapters) fail('TEST_ONLY adapters can only be registered in tests');
        if ((d.allowedHosts ?? []).length > 0) fail('TEST_ONLY adapters must not declare hosts');
        break;
      case 'SANDBOX_ONLY':
      case 'CERTIFIED':
        break;
      default:
        fail('unknown integrationStatus');
    }
  }

  list(): AdapterDescriptor[] {
    return [...this.byId.values()].map((a) => a.descriptor);
  }

  get(adapterId: string): OtaChannelAdapter {
    const adapter = this.byId.get(adapterId);
    if (!adapter) {
      throw new OtaAdapterError('NOT_CONFIGURED', 'No OTA adapter is registered with this id', {
        code: 'OTA_ADAPTER_NOT_FOUND',
      });
    }
    return adapter;
  }

  forProvider(provider: OtaProviderCode): OtaChannelAdapter[] {
    return [...this.byId.values()].filter((a) => a.descriptor.providers.includes(provider));
  }

  resolve(provider: OtaProviderCode, adapterId?: string): OtaChannelAdapter {
    if (adapterId) {
      const adapter = this.get(adapterId);
      if (!adapter.descriptor.providers.includes(provider)) {
        throw new OtaAdapterError('NOT_CONFIGURED', 'The OTA adapter does not serve this provider', {
          code: 'OTA_ADAPTER_PROVIDER_MISMATCH',
        });
      }
      return adapter;
    }
    const candidates = this.forProvider(provider);
    if (candidates.length === 0) {
      throw new OtaAdapterError('NOT_CONFIGURED', 'No OTA adapter is registered for this provider', {
        code: 'OTA_ADAPTER_NOT_FOUND',
      });
    }
    if (candidates.length > 1) {
      throw new OtaAdapterError('NOT_CONFIGURED', 'Several OTA adapters serve this provider; an adapter id is required', {
        code: 'OTA_ADAPTER_AMBIGUOUS',
      });
    }
    return candidates[0];
  }

  /** Returns the capability, or throws UNSUPPORTED when the adapter does not declare it. */
  requireCapability<K extends CapabilityName>(adapter: OtaChannelAdapter, name: K): CapabilityImplementations[K] {
    const capability = adapter.descriptor.capabilities[name] ? adapter.capabilities[name] : undefined;
    if (!capability) {
      throw new OtaAdapterError('UNSUPPORTED', `The OTA adapter does not support ${name}`, {
        code: 'OTA_CAPABILITY_NOT_SUPPORTED',
      });
    }
    return capability as CapabilityImplementations[K];
  }
}
