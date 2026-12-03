import { BadRequestException } from '@nestjs/common';
import { ReservationsService } from './reservations.service';

describe('ReservationsService unit checks', () => {
  const service = new ReservationsService({} as never, {} as never);

  it('rejects checkOutDate on or before checkInDate', async () => {
    await expect(
      service.createReservation(
        { tenantId: 't1', userId: 'u1', role: 'TENANT_OWNER' as never, propertyIds: ['p1'] },
        'p1',
        {
          checkInDate: '2026-12-20',
          checkOutDate: '2026-12-20',
          guestName: 'Test Guest',
          rooms: [{ roomTypeId: '11111111-1111-4111-8111-111111111111', quantity: 1, adults: 1, children: 0 }],
        },
      ),
    ).rejects.toThrow(BadRequestException);
  });
});

