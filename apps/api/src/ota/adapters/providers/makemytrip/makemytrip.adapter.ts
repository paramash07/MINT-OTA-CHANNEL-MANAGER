import { OtaProviderCode } from '@prisma/client';
import { NotImplementedProviderAdapter, notImplementedDescriptor } from '../not-implemented-provider.adapter';

/**
 * MakeMyTrip placeholder (Phase 8E). Provider-specific code (request/response mapping,
 * authentication, capability declarations) belongs in this folder and may only be
 * written from MakeMyTrip's authorized integration specification or the authorized
 * connectivity partner's specification. Nothing here contacts MakeMyTrip.
 */
export class MakeMyTripAdapter extends NotImplementedProviderAdapter {
  readonly descriptor = notImplementedDescriptor('makemytrip.direct', OtaProviderCode.MAKEMYTRIP, 'MakeMyTrip');
}
