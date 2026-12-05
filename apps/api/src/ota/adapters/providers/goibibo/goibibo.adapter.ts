import { OtaProviderCode } from '@prisma/client';
import { NotImplementedProviderAdapter, notImplementedDescriptor } from '../not-implemented-provider.adapter';

/**
 * Goibibo placeholder (Phase 8E). Provider-specific code (request/response mapping,
 * authentication, capability declarations) belongs in this folder and may only be
 * written from Goibibo's authorized integration specification or the authorized
 * connectivity partner's specification. Nothing here contacts Goibibo.
 */
export class GoibiboAdapter extends NotImplementedProviderAdapter {
  readonly descriptor = notImplementedDescriptor('goibibo.direct', OtaProviderCode.GOIBIBO, 'Goibibo');
}
