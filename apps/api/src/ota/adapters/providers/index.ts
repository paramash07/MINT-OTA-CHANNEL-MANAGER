import { OtaChannelAdapter } from '../core/ota-channel-adapter';
import { AgodaAdapter } from './agoda/agoda.adapter';
import { AirbnbAdapter } from './airbnb/airbnb.adapter';
import { BookingComAdapter } from './booking-com/booking-com.adapter';
import { ExpediaAdapter } from './expedia/expedia.adapter';
import { GoibiboAdapter } from './goibibo/goibibo.adapter';
import { MakeMyTripAdapter } from './makemytrip/makemytrip.adapter';

/**
 * Adapters registered in the running application. Test doubles must never be added
 * here; the registry also refuses TEST_ONLY adapters outside tests.
 */
export function createProductionAdapters(): OtaChannelAdapter[] {
  return [
    new BookingComAdapter(),
    new AgodaAdapter(),
    new MakeMyTripAdapter(),
    new GoibiboAdapter(),
    new ExpediaAdapter(),
    new AirbnbAdapter(),
  ];
}
