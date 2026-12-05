import { OtaAdapterError } from './adapters/core/ota-adapter-error';

/**
 * Why rates are being prepared for an OTA. Required wherever rate updates are built,
 * so the pricing approval gate (AGENTS.md §1.4) is enforced in one place.
 *
 * - RATE_CALENDAR: rates entered by a user in the Phase 6 rate calendar.
 * - PRICING_RECOMMENDATION: rates originating from a Phase 9 recommendation. Only an
 *   explicitly APPROVED recommendation may ever be published. Phase 10 (pricing
 *   approval) does not exist yet, so the approval itself cannot be verified against
 *   stored records here; that verification must be added with Phase 10.
 */
export type RatePushIntent =
  | { source: 'RATE_CALENDAR' }
  | { source: 'PRICING_RECOMMENDATION'; recommendationId: string; approvalStatus: string };

export function assertRatePushAllowed(intent: RatePushIntent | null | undefined): void {
  if (!intent) {
    throw new OtaAdapterError('VALIDATION', 'A rate push intent is required', { code: 'OTA_RATE_INTENT_REQUIRED' });
  }
  if (intent.source === 'RATE_CALENDAR') return;
  if (intent.source === 'PRICING_RECOMMENDATION') {
    if (!intent.recommendationId?.trim() || intent.approvalStatus !== 'APPROVED') {
      throw new OtaAdapterError('VALIDATION', 'Unapproved pricing recommendations must never be published to OTAs', {
        code: 'OTA_RATE_NOT_APPROVED',
      });
    }
    return;
  }
  throw new OtaAdapterError('VALIDATION', 'Unknown rate push intent', { code: 'OTA_RATE_INTENT_UNKNOWN' });
}
