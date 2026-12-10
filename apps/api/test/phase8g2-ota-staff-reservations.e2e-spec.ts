process.env.DATABASE_URL =
  process.env.DATABASE_URL ||
  'postgresql://mint_user:mint_dev_password@localhost:5432/mint_ota_db?schema=public';

import { INestApplication, Logger, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import { randomUUID } from 'crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { GlobalHttpExceptionFilter } from '../src/common/filters/http-exception.filter';
import { PrismaService } from '../src/prisma/prisma.service';

describe('Phase 8G.2 OTA staff reservation operations (e2e)', () => {
  let app: INestApplication | undefined;
  let prisma: PrismaService;
  let tenantId: string;
  let propertyId: string;
  let ownerToken: string;
  let otherPropertyId: string;
  let staffToken: string;
  let otherTenantToken: string;
  const tenants: string[] = [];
  const arrival = '2027-03-11';
  const departure = '2027-03-12';
  const nextDeparture = '2027-03-13';
  const date = (day: string) => new Date(day + 'T00:00:00Z');
  const server = () => request(app!.getHttpServer());
  const bearer = (token: string) => 'Bearer ' + token;
  const route = (property = propertyId) => '/api/v1/properties/' + property;
  const reservationUrl = (id: string, property = propertyId) =>
    route(property) + '/reservations/' + id;
  const room = (roomTypeId: string, quantity: number) => ({
    roomTypeId,
    quantity,
    adults: 1,
    children: 0,
  });
  const property = {
    propertyType: 'HOTEL',
    timezone: 'Asia/Kolkata',
    currency: 'INR',
    countryCode: 'IN',
    city: 'Panaji',
  };
  const password = 'OtaTestPassword#2027';

  async function register() {
    const name = 'OTA Test ' + randomUUID();
    const result = await server()
      .post('/api/v1/auth/register-hotel')
      .send({
        ...property,
        tenantName: name,
        propertyName: name,
        fullName: 'Test Owner',
        email: randomUUID() + '@mint-test.local',
        password,
      })
      .expect(201);
    tenants.push(result.body.user.tenantId);
    return result.body;
  }

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication();
    app.use(cookieParser());
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
    );
    app.useGlobalFilters(new GlobalHttpExceptionFilter());
    await app.init();
    prisma = app.get(PrismaService);
    const owner = await register();
    tenantId = owner.user.tenantId;
    ownerToken = owner.accessToken;
    propertyId = owner.user.propertyIds[0];
    otherTenantToken = (await register()).accessToken;

    otherPropertyId = (
      await server()
        .post('/api/v1/properties')
        .set('Authorization', bearer(ownerToken))
        .send({ ...property, name: 'Second Property' })
        .expect(201)
    ).body.id;
    const email = randomUUID() + '@mint-test.local';
    await server()
      .post('/api/v1/users')
      .set('Authorization', bearer(ownerToken))
      .send({
        email,
        password,
        fullName: 'Test Staff',
        role: 'STAFF',
        propertyIds: [otherPropertyId],
      })
      .expect(201);
    staffToken = (await server().post('/api/v1/auth/login').send({ email, password }).expect(200))
      .body.accessToken;
  });

  afterAll(async () => {
    try {
      if (tenants.length) {
        const where = { tenantId: { in: tenants } };
        await prisma.reservationInventoryAllocation.deleteMany({ where });
        await prisma.reservationIdempotencyKey.deleteMany({ where });
        await prisma.auditLog.deleteMany({ where });
        await prisma.tenant.deleteMany({ where: { id: { in: tenants } } });
      }
    } finally {
      await app?.close();
    }
  });

  function modify(
    id: string,
    body: object,
    key: string = randomUUID(),
    token = ownerToken,
    property = propertyId,
  ) {
    return server()
      .patch(reservationUrl(id, property))
      .set('Authorization', bearer(token))
      .set('Idempotency-Key', key)
      .send(body);
  }

  function cancel(
    id: string,
    expectedVersion: number,
    key: string = randomUUID(),
    token = ownerToken,
  ) {
    return server()
      .post(reservationUrl(id) + '/cancel')
      .set('Authorization', bearer(token))
      .set('Idempotency-Key', key)
      .send({ expectedVersion });
  }

  async function createRoomType(totalPhysicalRooms: number) {
    return prisma.roomType.create({
      data: {
        tenantId,
        propertyId,
        code: randomUUID().slice(0, 8),
        name: 'Test Room',
        totalPhysicalRooms,
        defaultBaseRate: 1000,
      },
    });
  }

  async function seedOta(requestedQty: number, allocatedQty: number, totalRooms: number) {
    const { id: roomTypeId } = await createRoomType(totalRooms);
    const scope = { tenantId, propertyId, roomTypeId };
    const { reservation, inventory, allocation } = await prisma.$transaction(async (tx) => {
      const reservation = await tx.reservation.create({
        data: {
          tenantId,
          propertyId,
          reservationCode: randomUUID(),
          source: 'BOOKING_COM',
          externalReservationId: randomUUID(),
          checkInDate: date(arrival),
          checkOutDate: date(departure),
          nights: 1,
          currency: 'INR',
          guestName: 'OTA Guest',
          totalAmount: 1000 * requestedQty,
          hasOverbooking: requestedQty > allocatedQty,
        },
      });
      await tx.reservationRoom.create({
        data: {
          tenantId,
          reservationId: reservation.id,
          ...room(roomTypeId, requestedQty),
          nightlyRatesJson: [{ date: arrival, baseRate: 1000, currency: 'INR' }],
          subtotalAmount: 1000 * requestedQty,
        },
      });
      const inventory = await tx.inventoryDay.create({
        data: {
          ...scope,
          inventoryDate: date(arrival),
          totalRooms,
          reservedRooms: allocatedQty,
          availableRooms: totalRooms - allocatedQty,
        },
      });
      const allocation = await tx.reservationInventoryAllocation.create({
        data: {
          ...scope,
          reservationId: reservation.id,
          inventoryDate: date(arrival),
          requestedQty,
          allocatedQty,
          overbookedQty: requestedQty - allocatedQty,
        },
      });
      return { reservation, inventory, allocation };
    });
    return { id: reservation.id, roomTypeId, inventory, allocation };
  }

  const ledger = (reservationId: string) =>
    prisma.reservationInventoryAllocation.findMany({
      where: { tenantId, propertyId, reservationId },
      orderBy: { id: 'asc' },
    });
  const stock = (roomTypeId: string, day = arrival) =>
    prisma.inventoryDay.findFirstOrThrow({
      where: { tenantId, propertyId, roomTypeId, inventoryDate: date(day) },
    });
  const adjust = (roomTypeId: string, day: string) =>
    server()
      .post(route() + '/inventory/adjust')
      .set('Authorization', bearer(ownerToken))
      .send({ roomTypeId, fromDate: day, toDate: day, delta: 1 });
  const eventRows = (reservationId: string) =>
    prisma.reservationEvent.findMany({
      where: { tenantId, reservationId },
      orderBy: { externalEventId: 'asc' },
    });
  const auditRows = (resourceId: string) =>
    prisma.auditLog.findMany({
      where: { tenantId, resourceId },
      orderBy: { id: 'asc' },
    });

  async function snapshot(reservationId: string, roomTypeId: string) {
    return {
      reservation: await prisma.reservation.findUniqueOrThrow({
        where: { id: reservationId },
        include: { rooms: { orderBy: { id: 'asc' } } },
      }),
      allocations: await ledger(reservationId),
      inventory: await prisma.inventoryDay.findMany({
        where: { tenantId, propertyId, roomTypeId },
        orderBy: { inventoryDate: 'asc' },
      }),
      events: await eventRows(reservationId),
      audits: await auditRows(reservationId),
      requests: await prisma.reservationIdempotencyKey.findMany({
        where: { tenantId, endpoint: { contains: reservationId } },
      }),
    };
  }

  const createDirect = (roomTypeId: string, key: string = randomUUID(), token = ownerToken) =>
    server()
      .post(route() + '/reservations')
      .set('Authorization', bearer(token))
      .set('Idempotency-Key', key)
      .send({
        checkInDate: arrival,
        checkOutDate: departure,
        guestName: 'Direct Guest',
        rooms: [room(roomTypeId, 1)],
      });

  async function openDestination() {
    const { id: roomTypeId } = await createRoomType(1);
    return prisma.inventoryDay.create({
      data: {
        tenantId,
        propertyId,
        roomTypeId,
        inventoryDate: date(arrival),
        totalRooms: 1,
        availableRooms: 1,
      },
    });
  }

  // Wait for PostgreSQL to report each request in the gate's blocking tree.
  // Identical-key requests can wait on the first request's idempotency INSERT.
  async function waitForBlockedRequests(gatePid: number, expected: number) {
    const deadline = Date.now() + 3000;
    do {
      const [result] = await prisma.$queryRaw<{ blocked: number }[]>`
        WITH RECURSIVE waiters(pid) AS (
          SELECT ${gatePid}::int
          UNION
          SELECT activity.pid
          FROM pg_stat_activity AS activity
          JOIN waiters ON waiters.pid = ANY(pg_blocking_pids(activity.pid))
          WHERE activity.datname = CURRENT_DATABASE() AND activity.wait_event_type = 'Lock'
        )
        SELECT (COUNT(*) - 1)::int AS blocked FROM waiters
      `;
      if (result.blocked >= expected) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    } while (Date.now() < deadline);
    throw new Error('Expected ' + expected + ' PostgreSQL lock waiters before releasing the gate');
  }

  async function raceOnInventory(
    inventoryId: string,
    first: () => request.Test,
    second: () => request.Test,
  ) {
    const pending: Promise<request.Response>[] = [];
    try {
      await prisma.$transaction(
        async (tx) => {
          const [gate] = await tx.$queryRaw<{ pid: number }[]>`
          SELECT pg_backend_pid() AS pid FROM "inventory_days" WHERE "id" = ${inventoryId}::uuid FOR UPDATE
        `;
          pending.push(first().then((response) => response));
          await waitForBlockedRequests(gate.pid, 1);
          pending.push(second().then((response) => response));
          await waitForBlockedRequests(gate.pid, 2);
        },
        { timeout: 8000 },
      );
    } finally {
      await Promise.allSettled(pending);
    }
    return Promise.all(pending);
  }

  it('retains episodes across increases, decreases, date moves and room-type moves', async () => {
    const { id, roomTypeId, allocation } = await seedOta(1, 1, 3);
    await modify(id, { expectedVersion: 1, rooms: [room(roomTypeId, 4)] }).expect(200);
    expect(await stock(roomTypeId)).toMatchObject({ reservedRooms: 3, availableRooms: 0 });
    expect(await ledger(id)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: allocation.id,
          requestedQty: 1,
          allocatedQty: 1,
          status: 'RELEASED',
          releasedAt: expect.any(Date),
        }),
        expect.objectContaining({
          requestedQty: 4,
          allocatedQty: 3,
          overbookedQty: 1,
          status: 'ACTIVE',
        }),
      ]),
    );
    expect(await prisma.reservation.findUnique({ where: { id } })).toMatchObject({
      hasOverbooking: true,
    });

    await modify(id, { expectedVersion: 2, rooms: [room(roomTypeId, 1)] }).expect(200);
    expect(await stock(roomTypeId)).toMatchObject({ reservedRooms: 1, availableRooms: 2 });
    expect(await prisma.reservation.findUnique({ where: { id } })).toMatchObject({
      hasOverbooking: false,
    });
    await modify(id, {
      expectedVersion: 3,
      checkInDate: departure,
      checkOutDate: nextDeparture,
    }).expect(200);
    expect(await stock(roomTypeId)).toMatchObject({ reservedRooms: 0, availableRooms: 3 });
    expect(await stock(roomTypeId, departure)).toMatchObject({
      reservedRooms: 1,
      availableRooms: 2,
    });

    const zero = await createRoomType(0);
    await modify(id, { expectedVersion: 4, rooms: [room(zero.id, 1)] }).expect(200);
    expect(await stock(roomTypeId, departure)).toMatchObject({
      reservedRooms: 0,
      availableRooms: 3,
    });
    expect(await stock(zero.id, departure)).toMatchObject({
      totalRooms: 0,
      reservedRooms: 0,
      availableRooms: 0,
    });
    const full = (await ledger(id)).find((row) => row.status === 'ACTIVE')!;
    expect(full).toMatchObject({
      roomTypeId: zero.id,
      requestedQty: 1,
      allocatedQty: 0,
      overbookedQty: 1,
    });

    await adjust(zero.id, departure).expect(201);
    const beforeGuestEdit = await stock(zero.id, departure);
    await modify(id, { expectedVersion: 5, guestName: 'Edited Guest' }).expect(200);
    expect((await ledger(id)).filter((row) => row.status === 'ACTIVE')).toEqual([full]);
    expect(await stock(zero.id, departure)).toEqual(beforeGuestEdit);

    await modify(id, {
      expectedVersion: 6,
      checkInDate: arrival,
      checkOutDate: departure,
      rooms: [room(roomTypeId, 1)],
    }).expect(200);
    const originalNight = (await ledger(id)).filter(
      (row) =>
        row.roomTypeId === roomTypeId && row.inventoryDate.getTime() === date(arrival).getTime(),
    );
    expect(originalNight.filter((row) => row.status === 'RELEASED')).toHaveLength(3);
    expect(originalNight.filter((row) => row.status === 'ACTIVE')).toHaveLength(1);
    const active = originalNight.find((row) => row.status === 'ACTIVE')!;
    await expect(
      prisma.reservationInventoryAllocation.create({
        data: {
          tenantId,
          propertyId,
          reservationId: id,
          roomTypeId,
          inventoryDate: active.inventoryDate,
          requestedQty: 1,
          allocatedQty: 1,
          overbookedQty: 0,
        },
      }),
    ).rejects.toMatchObject({ code: 'P2002' });
    expect(await eventRows(id)).toHaveLength(6);
    expect(await auditRows(id)).toHaveLength(6);
  });

  it('releases allocated inventory only, preserves DIRECT holds and authorizes every replay', async () => {
    const { id, roomTypeId, allocation } = await seedOta(4, 1, 2);
    const direct = await server()
      .post(route() + '/reservations')
      .set('Authorization', bearer(ownerToken))
      .send({
        checkInDate: arrival,
        checkOutDate: departure,
        guestName: 'Direct Guest',
        rooms: [room(roomTypeId, 1)],
      })
      .expect(201);
    const body = { expectedVersion: 1, guestName: 'Edited OTA Guest' };
    const edited = await modify(id, body, 'guest-edit').expect(200);
    expect(edited.body.events).toEqual([
      expect.objectContaining({ eventType: 'MODIFY', status: 'PROCESSED' }),
    ]);
    expect((await modify(id, body, 'guest-edit').expect(200)).body).toEqual(edited.body);
    await modify(id, body, 'guest-edit', staffToken).expect(403);
    await modify(id, body, 'guest-edit', otherTenantToken).expect(404);
    await modify(id, body, 'guest-edit', ownerToken, otherPropertyId).expect(409);
    await modify(id, body, 'wrong-property', ownerToken, otherPropertyId).expect(404);
    await modify(id, body, 'stale-version').expect(409);
    expect(await ledger(id)).toEqual([allocation]);

    const cancelled = await cancel(id, 2, 'cancel').expect(200);
    expect(cancelled.body.events).toEqual([
      expect.objectContaining({ eventType: 'CANCEL', status: 'PROCESSED' }),
    ]);
    expect((await cancel(id, 2, 'cancel').expect(200)).body).toEqual(cancelled.body);
    await cancel(id, 2, 'cancel', staffToken).expect(403);
    await cancel(id, 2, 'cancel', otherTenantToken).expect(404);
    await cancel(id, 3, 'cancel-again').expect(409);
    expect(await stock(roomTypeId)).toMatchObject({ reservedRooms: 1, availableRooms: 1 });
    expect(await ledger(id)).toEqual([
      expect.objectContaining({
        id: allocation.id,
        requestedQty: 4,
        allocatedQty: 1,
        overbookedQty: 3,
        status: 'RELEASED',
        releasedAt: expect.any(Date),
      }),
    ]);
    expect(await prisma.reservation.findUnique({ where: { id } })).toMatchObject({
      hasOverbooking: false,
    });
    expect(await eventRows(id)).toHaveLength(2);
    expect(await auditRows(id)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          action: 'RESERVATION_CANCELLED',
          metadataJson: expect.objectContaining({ releasedRoomNights: 1 }),
        }),
        expect.objectContaining({ action: 'RESERVATION_MODIFIED' }),
      ]),
    );

    await modify(direct.body.id, { expectedVersion: 1, rooms: [room(roomTypeId, 2)] }).expect(200);
    expect(await stock(roomTypeId)).toMatchObject({ reservedRooms: 2, availableRooms: 0 });
    await cancel(direct.body.id, 2).expect(200);
    expect(await stock(roomTypeId)).toMatchObject({ reservedRooms: 0, availableRooms: 2 });
    expect(await ledger(direct.body.id)).toEqual([]);
    expect(await eventRows(direct.body.id)).toEqual([]);
  });

  it.each(['missing', 'wrong demand', 'wrong inventory balance'] as const)(
    'rejects modification and cancellation with %s allocation history',
    async (problem) => {
      const { id, roomTypeId, allocation, inventory } = await seedOta(2, 1, 3);
      if (problem === 'missing') {
        await prisma.reservationInventoryAllocation.delete({ where: { id: allocation.id } });
      } else if (problem === 'wrong demand') {
        await prisma.reservationInventoryAllocation.update({
          where: { id: allocation.id },
          data: { requestedQty: 3, overbookedQty: 2 },
        });
      } else {
        // The per-row inventory invariant still holds, but the ledger cannot reconcile the second hold.
        await prisma.inventoryDay.update({
          where: { id: inventory.id },
          data: { reservedRooms: 2, availableRooms: 1 },
        });
      }
      const before = await snapshot(id, roomTypeId);
      const edit = await modify(id, { expectedVersion: 1, guestName: 'Rejected Guest' }).expect(
        409,
      );
      expect(edit.body.error).toBe('OTA_ALLOCATION_INCONSISTENT');
      const cancelled = await cancel(id, 1).expect(409);
      expect(cancelled.body.error).toBe('OTA_ALLOCATION_INCONSISTENT');
      expect(await snapshot(id, roomTypeId)).toEqual(before);
    },
  );

  it('rejects cancellation if one night of a multi-night allocation is missing', async () => {
    const { id, roomTypeId } = await seedOta(1, 1, 2);
    await modify(id, { expectedVersion: 1, checkOutDate: nextDeparture }).expect(200);
    await prisma.reservationInventoryAllocation.deleteMany({
      where: { reservationId: id, inventoryDate: date(departure) },
    });
    const before = await snapshot(id, roomTypeId);
    const result = await cancel(id, 2).expect(409);
    expect(result.body.error).toBe('OTA_ALLOCATION_INCONSISTENT');
    expect(await snapshot(id, roomTypeId)).toEqual(before);
  });

  it.each(['MODIFY', 'CANCEL'] as const)(
    'rolls back inventory, allocation, reservation, audit and idempotency on a late %s event failure',
    async (eventType) => {
      const { id, roomTypeId } = await seedOta(1, 1, 3);
      const conflict = await prisma.reservationEvent.create({
        data: {
          tenantId,
          reservationId: id,
          source: 'BOOKING_COM',
          externalEventId: 'staff:' + id + ':2',
          eventType,
          payloadHash: '0'.repeat(64),
        },
      });
      const before = await snapshot(id, roomTypeId);
      const body = { expectedVersion: 1, rooms: [room(roomTypeId, 3)] };
      const operation = () =>
        eventType === 'MODIFY' ? modify(id, body, 'rollback') : cancel(id, 1, 'rollback');
      const errorLog = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      try {
        await operation().expect(500);
        expect(errorLog).toHaveBeenCalledWith(
          expect.stringContaining(
            'Unique constraint failed on the fields: (`tenantId`,`source`,`externalEventId`)',
          ),
          expect.any(String),
        );
      } finally {
        errorLog.mockRestore();
      }
      expect(await snapshot(id, roomTypeId)).toEqual(before);
      await prisma.reservationEvent.delete({ where: { id: conflict.id } });
      await operation().expect(200);
    },
  );

  it('rejects a move to a missing destination calendar row that already has a DIRECT hold', async () => {
    const ota = await seedOta(1, 1, 1);
    const { id: roomTypeId } = await createRoomType(1);
    // Model a confirmed stay whose calendar row is missing, without deleting inventory.
    const direct = await prisma.reservation.create({
      data: {
        tenantId,
        propertyId,
        reservationCode: randomUUID(),
        source: 'DIRECT',
        checkInDate: date(arrival),
        checkOutDate: date(departure),
        nights: 1,
        currency: 'INR',
        guestName: 'Existing DIRECT Guest',
        totalAmount: 1000,
        rooms: {
          create: { tenantId, ...room(roomTypeId, 1), nightlyRatesJson: [], subtotalAmount: 1000 },
        },
      },
    });
    const beforeOta = await snapshot(ota.id, ota.roomTypeId);
    const beforeDirect = await snapshot(direct.id, roomTypeId);
    expect(beforeDirect.inventory).toEqual([]);
    expect(beforeDirect.reservation.rooms).toHaveLength(1);

    const result = await modify(ota.id, {
      expectedVersion: 1,
      rooms: [room(roomTypeId, 1)],
    }).expect(409);
    expect(result.body.error).toBe('OTA_ALLOCATION_INCONSISTENT');
    expect(await snapshot(ota.id, ota.roomTypeId)).toEqual(beforeOta);
    expect(await snapshot(direct.id, roomTypeId)).toEqual(beforeDirect);
  });

  it('rejects a move to an existing destination calendar row that understates DIRECT holds', async () => {
    const ota = await seedOta(1, 1, 1);
    const { id: roomTypeId } = await createRoomType(1);
    const direct = (await createDirect(roomTypeId).expect(201)).body;
    const day = await stock(roomTypeId);
    await prisma.inventoryDay.update({
      where: { id: day.id },
      data: { reservedRooms: 0, availableRooms: 1 },
    });
    const beforeOta = await snapshot(ota.id, ota.roomTypeId);
    const beforeDirect = await snapshot(direct.id, roomTypeId);

    const result = await modify(ota.id, {
      expectedVersion: 1,
      rooms: [room(roomTypeId, 1)],
    }).expect(409);
    expect(result.body.error).toBe('OTA_ALLOCATION_INCONSISTENT');
    expect(await snapshot(ota.id, ota.roomTypeId)).toEqual(beforeOta);
    expect(await snapshot(direct.id, roomTypeId)).toEqual(beforeDirect);
  });

  it('initializes and allocates an empty destination night', async () => {
    const ota = await seedOta(1, 1, 1);
    const { id: roomTypeId } = await createRoomType(1);
    const before = await snapshot(ota.id, roomTypeId);
    expect(before.inventory).toEqual([]);

    await modify(ota.id, { expectedVersion: 1, rooms: [room(roomTypeId, 1)] }).expect(200);
    expect(await stock(roomTypeId)).toMatchObject({ reservedRooms: 1, availableRooms: 0 });
    expect(await stock(ota.roomTypeId)).toMatchObject({ reservedRooms: 0, availableRooms: 1 });
    expect((await ledger(ota.id)).filter((row) => row.status === 'ACTIVE')).toEqual([
      expect.objectContaining({ roomTypeId, allocatedQty: 1, overbookedQty: 0 }),
    ]);
  });

  it.each(['missing', 'wrong demand'] as const)(
    'rejects %s coverage on another OTA reservation even when the day total balances',
    async (problem) => {
      const holder = await seedOta(1, 1, 1);
      const neighbor = await seedOta(1, 1, 1);
      await modify(neighbor.id, { expectedVersion: 1, rooms: [room(holder.roomTypeId, 1)] }).expect(
        200,
      );
      const active = (await ledger(neighbor.id)).find((row) => row.status === 'ACTIVE')!;
      expect(active).toMatchObject({ requestedQty: 1, allocatedQty: 0, overbookedQty: 1 });
      await prisma.reservationInventoryAllocation.update({
        where: { id: active.id },
        data:
          problem === 'missing'
            ? { status: 'RELEASED', releasedAt: new Date() }
            : { requestedQty: 2, overbookedQty: 2 },
      });
      const beforeHolder = await snapshot(holder.id, holder.roomTypeId);
      const beforeNeighbor = await snapshot(neighbor.id, holder.roomTypeId);

      const edit = await modify(holder.id, {
        expectedVersion: 1,
        guestName: 'Rejected Guest',
      }).expect(409);
      expect(edit.body.error).toBe('OTA_ALLOCATION_INCONSISTENT');
      const cancellation = await cancel(holder.id, 1).expect(409);
      expect(cancellation.body.error).toBe('OTA_ALLOCATION_INCONSISTENT');
      expect(await snapshot(holder.id, holder.roomTypeId)).toEqual(beforeHolder);
      expect(await snapshot(neighbor.id, holder.roomTypeId)).toEqual(beforeNeighbor);
    },
  );

  it('requires current property access before replaying a cached DIRECT creation', async () => {
    const { id: roomTypeId } = await createRoomType(1);
    const key = randomUUID();
    const created = await createDirect(roomTypeId, key).expect(201);
    const before = await snapshot(created.body.id, roomTypeId);
    const denied = await createDirect(roomTypeId, key, staffToken).expect(403);
    expect(denied.body).not.toHaveProperty('id');
    expect(denied.body).not.toHaveProperty('guestName');
    expect(denied.body).not.toHaveProperty('rooms');
    const replay = await createDirect(roomTypeId, key).expect(201);
    expect(replay.body).toEqual(created.body);
    expect(await snapshot(created.body.id, roomTypeId)).toEqual(before);
  });

  it.each(['DIRECT first', 'OTA first'] as const)(
    'serializes a last-room DIRECT booking and an OTA move (%s)',
    async (first) => {
      const ota = await seedOta(1, 1, 1);
      const destination = await openDestination();
      const move = () =>
        modify(ota.id, { expectedVersion: 1, rooms: [room(destination.roomTypeId, 1)] });
      const direct = () => createDirect(destination.roomTypeId);
      const [firstResponse, secondResponse] =
        first === 'DIRECT first'
          ? await raceOnInventory(destination.id, direct, move)
          : await raceOnInventory(destination.id, move, direct);
      const [directResponse, moveResponse] =
        first === 'DIRECT first'
          ? [firstResponse, secondResponse]
          : [secondResponse, firstResponse];
      expect(moveResponse.status).toBe(200);
      const directWon = first === 'DIRECT first';
      expect(directResponse.status).toBe(directWon ? 201 : 409);
      expect(moveResponse.body.events).toHaveLength(1);
      expect((await ledger(ota.id)).filter((row) => row.status === 'ACTIVE')).toEqual([
        expect.objectContaining({
          allocatedQty: directWon ? 0 : 1,
          overbookedQty: directWon ? 1 : 0,
        }),
      ]);
      expect(await stock(destination.roomTypeId)).toMatchObject({
        reservedRooms: 1,
        availableRooms: 0,
      });
      expect(await stock(ota.roomTypeId)).toMatchObject({ reservedRooms: 0, availableRooms: 1 });
    },
  );

  it('serializes OTA moves from two reservations competing for the same last room', async () => {
    const first = await seedOta(1, 1, 1);
    const second = await seedOta(1, 1, 1);
    const destination = await openDestination();
    const body = { expectedVersion: 1, rooms: [room(destination.roomTypeId, 1)] };
    const responses = await raceOnInventory(
      destination.id,
      () => modify(first.id, body),
      () => modify(second.id, body),
    );
    expect(responses.map((response) => response.status)).toEqual([200, 200]);
    const [firstLedger, secondLedger] = await Promise.all([ledger(first.id), ledger(second.id)]);
    expect(firstLedger).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          status: 'ACTIVE',
          roomTypeId: destination.roomTypeId,
          allocatedQty: 1,
          overbookedQty: 0,
        }),
        expect.objectContaining({
          status: 'RELEASED',
          roomTypeId: first.roomTypeId,
          allocatedQty: 1,
        }),
      ]),
    );
    expect(secondLedger).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          status: 'ACTIVE',
          roomTypeId: destination.roomTypeId,
          allocatedQty: 0,
          overbookedQty: 1,
        }),
        expect.objectContaining({
          status: 'RELEASED',
          roomTypeId: second.roomTypeId,
          allocatedQty: 1,
        }),
      ]),
    );
    expect(await stock(destination.roomTypeId)).toMatchObject({
      reservedRooms: 1,
      availableRooms: 0,
    });
  });

  it.each(['block first', 'OTA first'] as const)(
    'serializes a calendar block and an OTA move (%s)',
    async (first) => {
      const ota = await seedOta(1, 1, 1);
      const destination = await openDestination();
      const move = () =>
        modify(ota.id, { expectedVersion: 1, rooms: [room(destination.roomTypeId, 1)] });
      const block = () =>
        server()
          .post(route() + '/inventory/block')
          .set('Authorization', bearer(ownerToken))
          .send({
            roomTypeId: destination.roomTypeId,
            fromDate: arrival,
            toDate: arrival,
            action: 'BLOCK',
            rooms: 1,
          });
      const [firstResponse, secondResponse] =
        first === 'block first'
          ? await raceOnInventory(destination.id, block, move)
          : await raceOnInventory(destination.id, move, block);
      const [blockResponse, moveResponse] =
        first === 'block first' ? [firstResponse, secondResponse] : [secondResponse, firstResponse];
      const blockWon = first === 'block first';
      expect(moveResponse.status).toBe(200);
      expect(blockResponse.status).toBe(blockWon ? 201 : 409);
      expect(await stock(destination.roomTypeId)).toMatchObject({
        blockedRooms: blockWon ? 1 : 0,
        reservedRooms: blockWon ? 0 : 1,
        availableRooms: 0,
      });
      expect((await ledger(ota.id)).filter((row) => row.status === 'ACTIVE')).toEqual([
        expect.objectContaining({
          allocatedQty: blockWon ? 0 : 1,
          overbookedQty: blockWon ? 1 : 0,
        }),
      ]);
    },
  );

  it('replays simultaneous copies of the same modification with one set of writes', async () => {
    const ota = await seedOta(1, 1, 2);
    const key = randomUUID();
    const edit = () =>
      modify(ota.id, { expectedVersion: 1, rooms: [room(ota.roomTypeId, 2)] }, key);
    const [first, replay] = await raceOnInventory(ota.inventory.id, edit, edit);
    expect([first.status, replay.status]).toEqual([200, 200]);
    expect(first.body.version).toBe(2);
    expect(replay.body).toEqual(first.body);
    const after = await snapshot(ota.id, ota.roomTypeId);
    expect(after.reservation.version).toBe(2);
    expect(after.allocations).toHaveLength(2);
    expect(after.events).toHaveLength(1);
    expect(after.audits).toHaveLength(1);
    expect(after.requests).toEqual([
      expect.objectContaining({ idempotencyKey: key, status: 'COMPLETED' }),
    ]);
    expect(after.inventory).toEqual([
      expect.objectContaining({ reservedRooms: 2, availableRooms: 0 }),
    ]);
  });

  it('serializes a versioned modification and cancellation with a concurrent inventory update', async () => {
    const { id, roomTypeId } = await seedOta(1, 1, 2);
    const [edited, cancelled, adjusted] = await Promise.all([
      modify(id, { expectedVersion: 1, rooms: [room(roomTypeId, 3)] }),
      cancel(id, 1),
      adjust(roomTypeId, arrival),
    ]);
    expect([edited.status, cancelled.status].sort()).toEqual([200, 409]);
    expect(adjusted.status).toBe(201);
    const reservation = await prisma.reservation.findUniqueOrThrow({ where: { id } });
    const inventory = await stock(roomTypeId);
    const active = (await ledger(id)).filter((row) => row.status === 'ACTIVE');
    const holds = active.reduce((sum, row) => sum + row.allocatedQty, 0);
    expect(reservation.version).toBe(2);
    expect(reservation.status).toBe(edited.status === 200 ? 'MODIFIED' : 'CANCELLED');
    expect(active).toHaveLength(edited.status === 200 ? 1 : 0);
    expect(inventory).toMatchObject({
      totalRooms: 3,
      reservedRooms: holds,
      availableRooms: 3 - holds,
    });
    expect(await eventRows(id)).toHaveLength(1);
    expect(await auditRows(id)).toHaveLength(1);
  });
});
