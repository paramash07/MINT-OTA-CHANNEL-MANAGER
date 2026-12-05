import { OtaProviderCode } from '@prisma/client';
import { NotImplementedProviderAdapter, notImplementedDescriptor } from '../not-implemented-provider.adapter';

/**
 * Expedia placeholder (Phase 8E). Provider-specific code (request/response mapping,
 * authentication, capability declarations) belongs in this folder and may only be
 * written from Expedia's authorized integration specification or the authorized
 * connectivity partner's specification. Nothing here contacts Expedia.
 */
export class ExpediaAdapter extends NotImplementedProviderAdapter {
  readonly descriptor = notImplementedDescriptor('expedia.direct', OtaProviderCode.EXPEDIA, 'Expedia');
}
