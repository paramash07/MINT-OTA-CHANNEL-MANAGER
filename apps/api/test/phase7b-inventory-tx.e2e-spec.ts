process.env.DATABASE_URL =
  process.env.DATABASE_URL ||
  'postgresql://mint_user:mint_dev_password@localhost:5432/mint_ota_db?schema=public';

import { ConflictException, INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { InventoryService } from '../src/inventory/inventory.service';
import { PrismaService } from '../src/prisma/prisma.service';

describe('Phase 7B Inventory Transaction & Concurrency (e2e)', () => {
  let app: INestApplication | undefined;
  let prisma: PrismaService;
  let inventoryService: InventoryService;

  const suffix = Date.now().toString();
  const createdTenantIds: string[] = [];

  let tenantId = '';
  let propertyId = '';
  let roomTypeAId = '';
  let roomTypeBId = '';

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    await app.init();

    prisma = app.get(PrismaService);
    inventoryService = app.get(InventoryService);

    const reg = await request(app.getHttpServer())
      .post('/auth/register-hotel')
      .send({
        tenantName: `Tx Inv Hotel ${suffix}`,
        fullName: 'Owner Tx',
        email: `p7b-owner-${suffix}@mint-test.local`,
        password: 'StrongPassTx#2026',
        propertyName: 'Tx Resort',
        propertyType: 'RESORT',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
        countryCode: 'IN',
        city: 'Goa',
      })
      .expect(201);

    tenantId = reg.body.user.tenantId;
    createdTenantIds.push(tenantId);
    propertyId = reg.body.user.propertyIds[0];
    const token = reg.body.accessToken;

    const rtA = await request(app.getHttpServer())
      .post(`/properties/${propertyId}/room-types`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        code: 'DLX',
        name: 'Deluxe Room',
        totalPhysicalRooms: 5,
        defaultBaseRate: 5000,
      })
      .expect(201);
    roomTypeAId = rtA.body.id;

    const rtB = await request(app.getHttpServer())
      .post(`/properties/${propertyId}/room-types`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        code: 'STE',
        name: 'Suite Room',
        totalPhysicalRooms: 2,
        defaultBaseRate: 9000,
      })
      .expect(201);
    roomTypeBId = rtB.body.id;
  }, 30000);

  afterAll(async () => {
    if (prisma && createdTenantIds.length > 0) {
      await prisma.auditLog.deleteMany({ where: { tenantId: { in: createdTenantIds } } });
      await prisma.tenant.deleteMany({ where: { id: { in: createdTenantIds } } });
    }
    if (app) {
      await app.close();
    }
  });

  it('allocates single room type across multiple nights excluding check-out date and releases cleanly', async () => {
    await prisma.$transaction((tx) =>
      inventoryService.allocateInventoryInTx(tx, [
        {
          tenantId,
          propertyId,
          roomTypeId: roomTypeAId,
          checkInDate: '2026-12-10',
          checkOutDate: '2026-12-13',
          quantity: 2,
        },
      ]),
    );

    const rows = await prisma.inventoryDay.findMany({
      where: {
        tenantId,
        propertyId,
        roomTypeId: roomTypeAId,
        inventoryDate: {
          gte: new Date('2026-12-10T00:00:00.000Z'),
          lte: new Date('2026-12-13T00:00:00.000Z'),
        },
      },
      orderBy: { inventoryDate: 'asc' },
    });

    expect(rows.map((r) => r.inventoryDate.toISOString().slice(0, 10))).toEqual([
      '2026-12-10',
      '2026-12-11',
      '2026-12-12',
    ]);
    expect(rows.every((r) => r.reservedRooms === 2 && r.availableRooms === 3)).toBe(true);

    // Release 2 rooms
    await prisma.$transaction((tx) =>
      inventoryService.releaseInventoryInTx(tx, [
        {
          tenantId,
          propertyId,
          roomTypeId: roomTypeAId,
          checkInDate: '2026-12-10',
          checkOutDate: '2026-12-13',
          quantity: 2,
        },
      ]),
    );

    const afterRelease = await prisma.inventoryDay.findMany({
      where: {
        tenantId,
        propertyId,
        roomTypeId: roomTypeAId,
        inventoryDate: {
          gte: new Date('2026-12-10T00:00:00.000Z'),
          lte: new Date('2026-12-12T00:00:00.000Z'),
        },
      },
    });
    expect(afterRelease.every((r) => r.reservedRooms === 0 && r.availableRooms === 5)).toBe(true);
  });

  it('rolls back entire multi-room-type transaction if one room type or one night lacks availability', async () => {
    // Pre-allocate 1 Suite on 2026-12-15 (leaving only 1 Suite available)
    await prisma.$transaction((tx) =>
      inventoryService.allocateInventoryInTx(tx, [
        {
          tenantId,
          propertyId,
          roomTypeId: roomTypeBId,
          checkInDate: '2026-12-15',
          checkOutDate: '2026-12-16',
          quantity: 1,
        },
      ]),
    );

    // Attempt to allocate 2 Deluxe (available=5) + 2 Suite (available=1 on 12-15) -> must roll back BOTH
    await expect(
      prisma.$transaction((tx) =>
        inventoryService.allocateInventoryInTx(tx, [
          {
            tenantId,
            propertyId,
            roomTypeId: roomTypeAId,
            checkInDate: '2026-12-14',
            checkOutDate: '2026-12-16',
            quantity: 2,
          },
          {
            tenantId,
            propertyId,
            roomTypeId: roomTypeBId,
            checkInDate: '2026-12-14',
            checkOutDate: '2026-12-16',
            quantity: 2,
          },
        ]),
      ),
    ).rejects.toThrow(ConflictException);

    // Verify Deluxe on 2026-12-14..15 was NOT partially allocated
    const dlxRows = await prisma.inventoryDay.findMany({
      where: {
        tenantId,
        propertyId,
        roomTypeId: roomTypeAId,
        inventoryDate: {
          gte: new Date('2026-12-14T00:00:00.000Z'),
          lte: new Date('2026-12-15T00:00:00.000Z'),
        },
      },
    });
    expect(dlxRows.every((r) => r.reservedRooms === 0 && r.availableRooms === 5)).toBe(true);
  });

  it('rejects release exceeding reservedRooms and handles duplicate pair aggregation', async () => {
    await expect(
      prisma.$transaction((tx) =>
        inventoryService.releaseInventoryInTx(tx, [
          {
            tenantId,
            propertyId,
            roomTypeId: roomTypeAId,
            checkInDate: '2026-12-10',
            checkOutDate: '2026-12-11',
            quantity: 1,
          },
        ]),
      ),
    ).rejects.toThrow(ConflictException);

    // Duplicate allocation pairs for same roomType/date aggregate to 5 rooms
    await prisma.$transaction((tx) =>
      inventoryService.allocateInventoryInTx(tx, [
        {
          tenantId,
          propertyId,
          roomTypeId: roomTypeAId,
          checkInDate: '2026-12-18',
          checkOutDate: '2026-12-19',
          quantity: 3,
        },
        {
          tenantId,
          propertyId,
          roomTypeId: roomTypeAId,
          checkInDate: '2026-12-18',
          checkOutDate: '2026-12-19',
          quantity: 2,
        },
      ]),
    );

    const row = await prisma.inventoryDay.findUnique({
      where: {
        tenantId_propertyId_roomTypeId_inventoryDate: {
          tenantId,
          propertyId,
          roomTypeId: roomTypeAId,
          inventoryDate: new Date('2026-12-18T00:00:00.000Z'),
        },
      },
    });
    expect(row?.reservedRooms).toBe(5);
    expect(row?.availableRooms).toBe(0);
  });

  it('allows exactly 5 successes and 15 conflicts out of 20 simultaneous allocations for 5 rooms', async () => {
    const attempts = Array.from({ length: 20 }, () =>
      prisma
        .$transaction((tx) =>
          inventoryService.allocateInventoryInTx(tx, [
            {
              tenantId,
              propertyId,
              roomTypeId: roomTypeAId,
              checkInDate: '2026-12-20',
              checkOutDate: '2026-12-22',
              quantity: 1,
            },
          ]),
        )
        .then(() => 'success' as const)
        .catch((err) => {
          if (err instanceof ConflictException) {
            return 'conflict' as const;
          }
          throw err;
        }),
    );

    const outcomes = await Promise.all(attempts);
    const successes = outcomes.filter((o) => o === 'success').length;
    const conflicts = outcomes.filter((o) => o === 'conflict').length;

    expect(successes).toBe(5);
    expect(conflicts).toBe(15);

    const rows = await prisma.inventoryDay.findMany({
      where: {
        tenantId,
        propertyId,
        roomTypeId: roomTypeAId,
        inventoryDate: {
          gte: new Date('2026-12-20T00:00:00.000Z'),
          lte: new Date('2026-12-21T00:00:00.000Z'),
        },
      },
    });
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.reservedRooms === 5 && r.availableRooms === 0)).toBe(true);
  });

  it('avoids deadlocks when concurrent transactions request multiple room types in opposite orders', async () => {
    const tx1 = prisma.$transaction((tx) =>
      inventoryService.allocateInventoryInTx(tx, [
        {
          tenantId,
          propertyId,
          roomTypeId: roomTypeAId,
          checkInDate: '2026-12-25',
          checkOutDate: '2026-12-27',
          quantity: 1,
        },
        {
          tenantId,
          propertyId,
          roomTypeId: roomTypeBId,
          checkInDate: '2026-12-25',
          checkOutDate: '2026-12-27',
          quantity: 1,
        },
      ]),
    );

    const tx2 = prisma.$transaction((tx) =>
      inventoryService.allocateInventoryInTx(tx, [
        {
          tenantId,
          propertyId,
          roomTypeId: roomTypeBId,
          checkInDate: '2026-12-25',
          checkOutDate: '2026-12-27',
          quantity: 1,
        },
        {
          tenantId,
          propertyId,
          roomTypeId: roomTypeAId,
          checkInDate: '2026-12-25',
          checkOutDate: '2026-12-27',
          quantity: 1,
        },
      ]),
    );

    await Promise.all([tx1, tx2]);

    const rowsA = await prisma.inventoryDay.findMany({
      where: {
        tenantId,
        propertyId,
        roomTypeId: roomTypeAId,
        inventoryDate: {
          gte: new Date('2026-12-25T00:00:00.000Z'),
          lte: new Date('2026-12-26T00:00:00.000Z'),
        },
      },
    });
    const rowsB = await prisma.inventoryDay.findMany({
      where: {
        tenantId,
        propertyId,
        roomTypeId: roomTypeBId,
        inventoryDate: {
          gte: new Date('2026-12-25T00:00:00.000Z'),
          lte: new Date('2026-12-26T00:00:00.000Z'),
        },
      },
    });

    expect(rowsA.every((r) => r.reservedRooms === 2 && r.availableRooms === 3)).toBe(true);
    expect(rowsB.every((r) => r.reservedRooms === 2 && r.availableRooms === 0)).toBe(true);
  });
});

