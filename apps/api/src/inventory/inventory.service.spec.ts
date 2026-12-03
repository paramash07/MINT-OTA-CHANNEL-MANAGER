import { BadRequestException } from '@nestjs/common';
import { InventoryService } from './inventory.service';

describe('InventoryService.prepareStayPairs', () => {
  const service = new InventoryService({} as never, {} as never);

  it('expands stay nights (check-in inclusive, check-out exclusive)', () => {
    const pairs = service.prepareStayPairs([
      {
        tenantId: 't1',
        propertyId: 'p1',
        roomTypeId: 'rt-1',
        checkInDate: '2026-12-10',
        checkOutDate: '2026-12-13',
        quantity: 2,
      },
    ]);

    expect(pairs.map((p) => p.inventoryDate)).toEqual([
      '2026-12-10',
      '2026-12-11',
      '2026-12-12',
    ]);
    expect(pairs.every((p) => p.quantity === 2)).toBe(true);
  });

  it('aggregates duplicate roomType/date pairs and sorts deterministically by roomTypeId ASC, inventoryDate ASC', () => {
    const pairs = service.prepareStayPairs([
      {
        tenantId: 't1',
        propertyId: 'p1',
        roomTypeId: 'rt-b',
        checkInDate: '2026-12-11',
        checkOutDate: '2026-12-12',
        quantity: 1,
      },
      {
        tenantId: 't1',
        propertyId: 'p1',
        roomTypeId: 'rt-a',
        checkInDate: '2026-12-10',
        checkOutDate: '2026-12-12',
        quantity: 1,
      },
      {
        tenantId: 't1',
        propertyId: 'p1',
        roomTypeId: 'rt-a',
        checkInDate: '2026-12-11',
        checkOutDate: '2026-12-13',
        quantity: 2,
      },
    ]);

    expect(pairs).toEqual([
      { tenantId: 't1', propertyId: 'p1', roomTypeId: 'rt-a', inventoryDate: '2026-12-10', quantity: 1 },
      { tenantId: 't1', propertyId: 'p1', roomTypeId: 'rt-a', inventoryDate: '2026-12-11', quantity: 3 },
      { tenantId: 't1', propertyId: 'p1', roomTypeId: 'rt-a', inventoryDate: '2026-12-12', quantity: 2 },
      { tenantId: 't1', propertyId: 'p1', roomTypeId: 'rt-b', inventoryDate: '2026-12-11', quantity: 1 },
    ]);
  });

  it('rejects invalid dates and non-positive or non-integer quantities', () => {
    expect(() =>
      service.prepareStayPairs([
        {
          tenantId: 't1',
          propertyId: 'p1',
          roomTypeId: 'rt-1',
          checkInDate: '2026-12-10',
          checkOutDate: '2026-12-10',
          quantity: 1,
        },
      ]),
    ).toThrow(BadRequestException);

    expect(() =>
      service.prepareStayPairs([
        {
          tenantId: 't1',
          propertyId: 'p1',
          roomTypeId: 'rt-1',
          checkInDate: '2026-12-10',
          checkOutDate: '2026-12-12',
          quantity: 0,
        },
      ]),
    ).toThrow(BadRequestException);
  });

  it('skips locking when old and new allocations have zero net delta', async () => {
    const queryMock = jest.fn();
    await service.applyReservationNetDeltaInTx(
      { $queryRaw: queryMock } as never,
      [
        {
          tenantId: 't1',
          propertyId: 'p1',
          roomTypeId: 'rt-1',
          checkInDate: '2026-12-10',
          checkOutDate: '2026-12-12',
          quantity: 1,
        },
      ],
      [
        {
          tenantId: 't1',
          propertyId: 'p1',
          roomTypeId: 'rt-1',
          checkInDate: '2026-12-10',
          checkOutDate: '2026-12-12',
          quantity: 1,
        },
      ],
    );

    expect(queryMock).not.toHaveBeenCalled();
  });
});

