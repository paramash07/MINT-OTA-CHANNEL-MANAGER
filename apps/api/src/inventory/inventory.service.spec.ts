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

describe('InventoryService.reconcileOtaReservationInTx', () => {
  const service = new InventoryService({} as never, {} as never);
  const scope = { tenantId: 'tenant', propertyId: 'property', reservationId: 'reservation' };
  const stay = {
    tenantId: scope.tenantId,
    propertyId: scope.propertyId,
    roomTypeId: 'room',
    checkInDate: '2026-12-10',
    checkOutDate: '2026-12-11',
  };

  it.each([
    { next: 3, allocated: 2, available: 4, nextAllocated: 2, delta: 0, shortfall: true },
    { next: 5, allocated: 2, available: 1, nextAllocated: 3, delta: 1, shortfall: true },
    { next: 1, allocated: 2, available: 1, nextAllocated: 1, delta: -1, shortfall: false },
    { next: 0, allocated: 0, available: 0, nextAllocated: 0, delta: 0, shortfall: false },
  ])(
    'reconciles demand 3 -> $next with $allocated held and $available available',
    async ({ next, allocated, available, nextAllocated, delta, shortfall }) => {
      const inventoryDate = new Date('2026-12-10T00:00:00Z');
      const allocation = {
        id: 'episode', roomTypeId: 'room', inventoryDate, releasedAt: null,
        requestedQty: 3, allocatedQty: allocated, overbookedQty: 3 - allocated,
      };
      const tx = {
        reservationInventoryAllocation: {
          findMany: jest.fn().mockResolvedValue([allocation]),
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
          createMany: jest.fn(),
        },
        roomType: { findFirst: jest.fn().mockResolvedValue({ totalPhysicalRooms: allocated + available }) },
        inventoryDay: { update: jest.fn() },
        $queryRaw: jest.fn()
          .mockResolvedValueOnce([{
            id: 'inventory', roomTypeId: 'room', inventoryDate, reservedRooms: allocated,
            availableRooms: available,
          }])
          .mockResolvedValueOnce([]),
        $executeRaw: jest.fn(),
      };

      const result = await service.reconcileOtaReservationInTx(
        tx as never, scope, [{ ...stay, quantity: 3 }], next ? [{ ...stay, quantity: next }] : [],
      );

      expect(result).toEqual({
        hasOverbooking: shortfall,
        releasedRoomNights: Math.max(0, -delta),
      });
      expect(tx.$executeRaw).not.toHaveBeenCalled();
      if (delta) {
        expect(tx.inventoryDay.update).toHaveBeenCalledWith({
          where: { id: 'inventory' },
          data: {
            reservedRooms: allocated + delta, availableRooms: available - delta,
            version: { increment: 1 },
          },
        });
      } else {
        expect(tx.inventoryDay.update).not.toHaveBeenCalled();
      }
      if (next === 3) {
        expect(tx.reservationInventoryAllocation.updateMany).not.toHaveBeenCalled();
      } else {
        expect(tx.reservationInventoryAllocation.updateMany).toHaveBeenCalledWith({
          where: { ...scope, id: { in: ['episode'] }, status: 'ACTIVE' },
          data: { status: 'RELEASED', releasedAt: expect.any(Date) },
        });
      }
      if (next > 0 && next !== 3) {
        expect(tx.reservationInventoryAllocation.createMany).toHaveBeenCalledWith({
          data: [{
            ...scope, roomTypeId: 'room', inventoryDate, requestedQty: next,
            allocatedQty: nextAllocated, overbookedQty: next - nextAllocated,
          }],
        });
      } else {
        expect(tx.reservationInventoryAllocation.createMany).not.toHaveBeenCalled();
      }
    },
  );
});
