import { OtaProviderCode } from '@prisma/client';
import { NotImplementedProviderAdapter, notImplementedDescriptor } from '../not-implemented-provider.adapter';

/**
 * Airbnb placeholder (Phase 8E). Provider-specific code (request/response mapping,
 * authentication, capability declarations) belongs in this folder and may only be
 * written from Airbnb's authorized integration specification or the authorized
 * connectivity partner's specification. Nothing here contacts Airbnb.
 */
export class AirbnbAdapter extends NotImplementedProviderAdapter {
  readonly descriptor = notImplementedDescriptor('airbnb.direct', OtaProviderCode.AIRBNB, 'Airbnb');
}
