import { OtaProviderCode } from '@prisma/client';
import { NotImplementedProviderAdapter, notImplementedDescriptor } from '../not-implemented-provider.adapter';

/**
 * Agoda placeholder (Phase 8E). Provider-specific code (request/response mapping,
 * authentication, capability declarations) belongs in this folder and may only be
 * written from Agoda's authorized integration specification or the authorized
 * connectivity partner's specification. Nothing here contacts Agoda.
 */
export class AgodaAdapter extends NotImplementedProviderAdapter {
  readonly descriptor = notImplementedDescriptor('agoda.direct', OtaProviderCode.AGODA, 'Agoda');
}
