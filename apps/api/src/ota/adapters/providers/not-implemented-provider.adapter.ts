import { OtaProviderCode } from '@prisma/client';
import {
  ADAPTER_DESCRIPTOR_SCHEMA_VERSION,
  AdapterDescriptor,
  CapabilityImplementations,
  OtaChannelAdapter,
} from '../core/ota-channel-adapter';

export const NOT_IMPLEMENTED_NOTES =
  'Placeholder only. No authorized provider specification or access has been supplied, so no endpoints, ' +
  'authentication method, credential fields or capabilities are defined. Every capability is unsupported.';

/**
 * Descriptor for a provider placeholder: no capabilities, no allowed hosts.
 * The route is recorded as DIRECT only to give the placeholder a stable id; a
 * connectivity-partner adapter for the same OTA can be registered alongside it later.
 */
export function notImplementedDescriptor(
  adapterId: string,
  provider: OtaProviderCode,
  displayName: string,
): AdapterDescriptor {
  return Object.freeze({
    descriptorSchemaVersion: ADAPTER_DESCRIPTOR_SCHEMA_VERSION,
    adapterId,
    adapterVersion: '0.0.0',
    route: 'DIRECT',
    partnerKey: null,
    providers: Object.freeze([provider]),
    displayName,
    integrationStatus: 'NOT_IMPLEMENTED',
    capabilities: Object.freeze({}),
    allowedHosts: Object.freeze([]),
    notes: NOT_IMPLEMENTED_NOTES,
  });
}

/** Base for provider placeholders. Subclasses only supply a descriptor. */
export abstract class NotImplementedProviderAdapter implements OtaChannelAdapter {
  abstract readonly descriptor: AdapterDescriptor;
  readonly capabilities: Readonly<Partial<CapabilityImplementations>> = Object.freeze({});
}
