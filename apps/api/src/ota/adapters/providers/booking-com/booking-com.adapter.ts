import { OtaProviderCode } from '@prisma/client';
import { NotImplementedProviderAdapter, notImplementedDescriptor } from '../not-implemented-provider.adapter';

/**
 * Booking.com placeholder (Phase 8E). Provider-specific code (request/response mapping,
 * authentication, capability declarations) belongs in this folder and may only be
 * written from Booking.com's authorized integration specification or the authorized
 * connectivity partner's specification. Nothing here contacts Booking.com.
 */
export class BookingComAdapter extends NotImplementedProviderAdapter {
  readonly descriptor = notImplementedDescriptor('booking-com.direct', OtaProviderCode.BOOKING_COM, 'Booking.com');
}
