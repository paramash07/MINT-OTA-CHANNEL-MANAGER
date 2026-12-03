process.env.DATABASE_URL =
  process.env.DATABASE_URL ||
  'postgresql://mint_user:mint_dev_password@localhost:5432/mint_ota_db?schema=public';

import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PasswordService } from '../src/auth/password.service';
import { GlobalHttpExceptionFilter } from '../src/common/filters/http-exception.filter';
import { PrismaService } from '../src/prisma/prisma.service';

describe('Phase 7C Reservation Creation Engine (e2e)', () => {
  let app: INestApplication | undefined;
  let prisma: PrismaService;
  let passwordService: PasswordService;

  const suffix = Date.now().toString();
  const createdTenantIds: string[] = [];
  const createdUserIds: string[] = [];

  let tenantAToken = '';
  let tenantAId = '';
  let propAId = '';
  let roomDlxId = '';
  let roomSteId = '';
  let roomZeroRateId = '';
  let ratePlanBarId = '';

  let staffToken = '';
  let viewerToken = '';
  let masterToken = '';

  let tenantBToken = '';
  let propBId = '';
  let roomBId = '';
  let ratePlanBId = '';

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.use(cookieParser());
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
        transformOptions: { enableImplicitConversion: true },
      }),
    );
    app.useGlobalFilters(new GlobalHttpExceptionFilter());
    await app.init();

    prisma = app.get(PrismaService);
    passwordService = app.get(PasswordService);

    // Master Admin
    const masterHash = await passwordService.hashPassword('MasterTestPass#2026');
    const masterEmail = `p7c-master-${suffix}@mint-test.local`;
    const master = await prisma.user.create({
      data: {
        tenantId: null,
        email: masterEmail,
        fullName: 'Master Test',
        passwordHash: masterHash,
        role: 'MINT_MASTER_ADMIN',
        isActive: true,
      },
    });
    createdUserIds.push(master.id);
    const mLogin = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: masterEmail, password: 'MasterTestPass#2026' })
      .expect(200);
    masterToken = mLogin.body.accessToken;

    // Tenant A
    const regA = await request(app.getHttpServer())
      .post('/api/v1/auth/register-hotel')
      .send({
        tenantName: `Res Hotel A ${suffix}`,
        fullName: 'Owner A',
        email: `p7c-owner-a-${suffix}@mint-test.local`,
        password: 'StrongPassA#2026',
        propertyName: 'Res Resort A',
        propertyType: 'RESORT',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
        countryCode: 'IN',
        city: 'Goa',
      })
      .expect(201);
    tenantAId = regA.body.user.tenantId;
    createdTenantIds.push(tenantAId);
    tenantAToken = regA.body.accessToken;
    propAId = regA.body.user.propertyIds[0];

    const dlx = await request(app.getHttpServer())
      .post(`/api/v1/properties/${propAId}/room-types`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({ code: 'DLX', name: 'Deluxe', totalPhysicalRooms: 5, defaultBaseRate: 4000 })
      .expect(201);
    roomDlxId = dlx.body.id;

    const ste = await request(app.getHttpServer())
      .post(`/api/v1/properties/${propAId}/room-types`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({ code: 'STE', name: 'Suite', totalPhysicalRooms: 2, defaultBaseRate: 8000 })
      .expect(201);
    roomSteId = ste.body.id;

    const zeroRt = await request(app.getHttpServer())
      .post(`/api/v1/properties/${propAId}/room-types`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({ code: 'ZERO', name: 'Unpriced', totalPhysicalRooms: 3, defaultBaseRate: 0 })
      .expect(201);
    roomZeroRateId = zeroRt.body.id;

    const bar = await request(app.getHttpServer())
      .post(`/api/v1/properties/${propAId}/rate-plans`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({ code: 'BAR', name: 'Best Available Rate', mealPlan: 'ROOM_ONLY' })
      .expect(201);
    ratePlanBarId = bar.body.id;

    // Set specific RateDay on 2026-12-10 for DLX (5000.50) while 2026-12-11 uses fallback (4000)
    await request(app.getHttpServer())
      .put(`/api/v1/properties/${propAId}/rates/day`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({
        roomTypeId: roomDlxId,
        ratePlanId: ratePlanBarId,
        rateDate: '2026-12-10',
        baseRate: 5000.5,
      })
      .expect(200);

    // STAFF and VIEWER users
    await request(app.getHttpServer())
      .post('/api/v1/users')
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({
        email: `p7c-staff-${suffix}@mint-test.local`,
        fullName: 'Staff A',
        password: 'StaffPassword#2026',
        role: 'STAFF',
        propertyIds: [propAId],
      })
      .expect(201);
    staffToken = (
      await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ email: `p7c-staff-${suffix}@mint-test.local`, password: 'StaffPassword#2026' })
        .expect(200)
    ).body.accessToken;

    await request(app.getHttpServer())
      .post('/api/v1/users')
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({
        email: `p7c-viewer-${suffix}@mint-test.local`,
        fullName: 'Viewer A',
        password: 'ViewerPassword#2026',
        role: 'VIEWER',
        propertyIds: [propAId],
      })
      .expect(201);
    viewerToken = (
      await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ email: `p7c-viewer-${suffix}@mint-test.local`, password: 'ViewerPassword#2026' })
        .expect(200)
    ).body.accessToken;

    // Tenant B
    const regB = await request(app.getHttpServer())
      .post('/api/v1/auth/register-hotel')
      .send({
        tenantName: `Res Hotel B ${suffix}`,
        fullName: 'Owner B',
        email: `p7c-owner-b-${suffix}@mint-test.local`,
        password: 'StrongPassB#2026',
        propertyName: 'Res Hotel B',
        propertyType: 'HOTEL',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
        countryCode: 'IN',
        city: 'Jaipur',
      })
      .expect(201);
    createdTenantIds.push(regB.body.user.tenantId);
    tenantBToken = regB.body.accessToken;
    propBId = regB.body.user.propertyIds[0];

    roomBId = (
      await request(app.getHttpServer())
        .post(`/api/v1/properties/${propBId}/room-types`)
        .set('Authorization', `Bearer ${tenantBToken}`)
        .send({ code: 'STD', name: 'Standard', totalPhysicalRooms: 5, defaultBaseRate: 3000 })
        .expect(201)
    ).body.id;

    ratePlanBId = (
      await request(app.getHttpServer())
        .post(`/api/v1/properties/${propBId}/rate-plans`)
        .set('Authorization', `Bearer ${tenantBToken}`)
        .send({ code: 'BAR', name: 'BAR B', mealPlan: 'ROOM_ONLY' })
        .expect(201)
    ).body.id;
  }, 30000);

  afterAll(async () => {
    if (prisma) {
      if (createdUserIds.length > 0) {
        await prisma.auditLog.deleteMany({ where: { actorUserId: { in: createdUserIds } } });
        await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
      }
      if (createdTenantIds.length > 0) {
        await prisma.reservationIdempotencyKey.deleteMany({
          where: { tenantId: { in: createdTenantIds } },
        });
        await prisma.auditLog.deleteMany({ where: { tenantId: { in: createdTenantIds } } });
        await prisma.tenant.deleteMany({ where: { id: { in: createdTenantIds } } });
      }
    }
    if (app) {
      await app.close();
    }
  });

  it('A, B, C, N, O: creates direct reservation with RateDay + fallback pricing, snapshots, and zero PII in audit logs', async () => {
    const res = await request(app!.getHttpServer())
      .post(`/api/v1/properties/${propAId}/reservations`)
      .set('Authorization', `Bearer ${staffToken}`)
      .send({
        checkInDate: '2026-12-10',
        checkOutDate: '2026-12-12',
        guestName: 'Rohan Sharma',
        guestEmail: 'rohan.sharma@example.com',
        guestPhone: '+919800000001',
        specialRequests: 'High floor quiet room',
        rooms: [
          { roomTypeId: roomDlxId, ratePlanId: ratePlanBarId, quantity: 2, adults: 2, children: 0 },
          { roomTypeId: roomSteId, quantity: 1, adults: 2, children: 1 },
        ],
      })
      .expect(201);

    expect(res.body.reservationCode).toMatch(/^MINT-20261210-[A-F0-9]{6}$/);
    expect(res.body.source).toBe('DIRECT');
    expect(res.body.status).toBe('CONFIRMED');
    expect(res.body.nights).toBe(2);
    expect(res.body.currency).toBe('INR');

    // DLX: (5000.50 + 4000) * 2 = 18001; STE: (8000 + 8000) * 1 = 16000; Total = 34001
    expect(res.body.rooms[0].subtotalAmount).toBe(18001);
    expect(res.body.rooms[1].subtotalAmount).toBe(16000);
    expect(res.body.totalAmount).toBe(34001);
    expect(res.body.rooms[0].nightlyRates).toEqual([
      { date: '2026-12-10', baseRate: 5000.5, currency: 'INR' },
      { date: '2026-12-11', baseRate: 4000, currency: 'INR' },
    ]);

    // N: Verify zero guest PII in audit_logs
    const audit = await prisma.auditLog.findFirst({
      where: { tenantId: tenantAId, resourceId: res.body.id, action: 'RESERVATION_CREATED' },
    });
    expect(audit).toBeDefined();
    const metaStr = JSON.stringify(audit?.metadataJson ?? {});
    expect(metaStr).not.toContain('Rohan');
    expect(metaStr).not.toContain('rohan.sharma@example.com');
    expect(metaStr).not.toContain('9800000001');
    expect(metaStr).not.toContain('High floor');
  });

  it('D & E: rejects missing/invalid pricing and mismatched currency', async () => {
    // Missing valid pricing (defaultBaseRate=0 and no RateDay)
    await request(app!.getHttpServer())
      .post(`/api/v1/properties/${propAId}/reservations`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({
        checkInDate: '2026-12-14',
        checkOutDate: '2026-12-15',
        guestName: 'No Price Guest',
        rooms: [{ roomTypeId: roomZeroRateId, quantity: 1, adults: 1, children: 0 }],
      })
      .expect(400);

    // Currency mismatch injected in rate_days row
    await prisma.rateDay.create({
      data: {
        tenantId: tenantAId,
        propertyId: propAId,
        roomTypeId: roomDlxId,
        ratePlanId: ratePlanBarId,
        rateDate: new Date('2026-12-14T00:00:00.000Z'),
        baseRate: 100,
        currency: 'USD',
        isActive: true,
      },
    });

    await request(app!.getHttpServer())
      .post(`/api/v1/properties/${propAId}/reservations`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({
        checkInDate: '2026-12-14',
        checkOutDate: '2026-12-15',
        guestName: 'Currency Mismatch Guest',
        rooms: [{ roomTypeId: roomDlxId, ratePlanId: ratePlanBarId, quantity: 1, adults: 1, children: 0 }],
      })
      .expect(400);
  });

  it('F & G: returns 409 on insufficient inventory and rolls back all reservation & inventory changes', async () => {
    const beforeReservations = await prisma.reservation.count({ where: { tenantId: tenantAId } });

    // DLX has 5 available on 2026-12-15, STE only has 2 physical rooms (requesting 3 STE must fail & roll back DLX!)
    await request(app!.getHttpServer())
      .post(`/api/v1/properties/${propAId}/reservations`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({
        checkInDate: '2026-12-15',
        checkOutDate: '2026-12-16',
        guestName: 'Rollback Guest',
        rooms: [
          { roomTypeId: roomDlxId, quantity: 2, adults: 2, children: 0 },
          { roomTypeId: roomSteId, quantity: 3, adults: 2, children: 0 },
        ],
      })
      .expect(409);

    const afterReservations = await prisma.reservation.count({ where: { tenantId: tenantAId } });
    expect(afterReservations).toBe(beforeReservations);

    const dlxInv = await prisma.inventoryDay.findUnique({
      where: {
        tenantId_propertyId_roomTypeId_inventoryDate: {
          tenantId: tenantAId,
          propertyId: propAId,
          roomTypeId: roomDlxId,
          inventoryDate: new Date('2026-12-15T00:00:00.000Z'),
        },
      },
    });
    expect(dlxInv?.reservedRooms ?? 0).toBe(0);
  });

  it('H & I: rejects cross-tenant room/rate access and unauthorized roles', async () => {
    // VIEWER cannot create reservation
    await request(app!.getHttpServer())
      .post(`/api/v1/properties/${propAId}/reservations`)
      .set('Authorization', `Bearer ${viewerToken}`)
      .send({
        checkInDate: '2026-12-16',
        checkOutDate: '2026-12-17',
        guestName: 'Viewer Attempt',
        rooms: [{ roomTypeId: roomDlxId, quantity: 1, adults: 1, children: 0 }],
      })
      .expect(403);

    // Master Admin cannot access hotel reservation route
    await request(app!.getHttpServer())
      .post(`/api/v1/properties/${propAId}/reservations`)
      .set('Authorization', `Bearer ${masterToken}`)
      .send({
        checkInDate: '2026-12-16',
        checkOutDate: '2026-12-17',
        guestName: 'Master Attempt',
        rooms: [{ roomTypeId: roomDlxId, quantity: 1, adults: 1, children: 0 }],
      })
      .expect(403);

    // Tenant A cannot use Tenant B's roomTypeId or ratePlanId
    await request(app!.getHttpServer())
      .post(`/api/v1/properties/${propAId}/reservations`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({
        checkInDate: '2026-12-16',
        checkOutDate: '2026-12-17',
        guestName: 'Cross Tenant Room',
        rooms: [{ roomTypeId: roomBId, quantity: 1, adults: 1, children: 0 }],
      })
      .expect(404);

    await request(app!.getHttpServer())
      .post(`/api/v1/properties/${propAId}/reservations`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({
        checkInDate: '2026-12-16',
        checkOutDate: '2026-12-17',
        guestName: 'Cross Tenant RatePlan',
        rooms: [{ roomTypeId: roomDlxId, ratePlanId: ratePlanBId, quantity: 1, adults: 1, children: 0 }],
      })
      .expect(404);
  });

  it('J, K, L: enforces idempotency replay, 409 on payload mismatch, and single creation under simultaneous identical requests', async () => {
    const idemKey = `res-idem-${suffix}`;
    const payload = {
      checkInDate: '2026-12-18',
      checkOutDate: '2026-12-19',
      guestName: 'Idempotent Guest',
      rooms: [{ roomTypeId: roomDlxId, quantity: 1, adults: 1, children: 0 }],
    };

    // L: 5 simultaneous identical requests with the same idempotency-key
    const concurrent = await Promise.all(
      Array.from({ length: 5 }, () =>
        request(app!.getHttpServer())
          .post(`/api/v1/properties/${propAId}/reservations`)
          .set('Authorization', `Bearer ${tenantAToken}`)
          .set('idempotency-key', idemKey)
          .send(payload),
      ),
    );

    expect(concurrent.every((r) => r.status === 201)).toBe(true);
    const codes = new Set(concurrent.map((r) => r.body.reservationCode));
    expect(codes.size).toBe(1);

    // Inventory deducted only once
    const inv = await prisma.inventoryDay.findUnique({
      where: {
        tenantId_propertyId_roomTypeId_inventoryDate: {
          tenantId: tenantAId,
          propertyId: propAId,
          roomTypeId: roomDlxId,
          inventoryDate: new Date('2026-12-18T00:00:00.000Z'),
        },
      },
    });
    expect(inv?.reservedRooms).toBe(1);

    // J: Replay with same key and same payload
    const replay = await request(app!.getHttpServer())
      .post(`/api/v1/properties/${propAId}/reservations`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .set('idempotency-key', idemKey)
      .send(payload)
      .expect(201);
    expect(replay.body.reservationCode).toBe(concurrent[0].body.reservationCode);

    // K: Same key with different payload returns 409
    await request(app!.getHttpServer())
      .post(`/api/v1/properties/${propAId}/reservations`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .set('idempotency-key', idemKey)
      .send({ ...payload, guestName: 'Different Guest' })
      .expect(409);
  });

  it('M: concurrent competing reservations cannot over-allocate inventory', async () => {
    // DLX has 5 physical rooms on 2026-12-26..2026-12-28. Launch 10 simultaneous 1-room bookings.
    const competing = await Promise.all(
      Array.from({ length: 10 }, (_, idx) =>
        request(app!.getHttpServer())
          .post(`/api/v1/properties/${propAId}/reservations`)
          .set('Authorization', `Bearer ${tenantAToken}`)
          .send({
            checkInDate: '2026-12-26',
            checkOutDate: '2026-12-28',
            guestName: `Competing Guest ${idx}`,
            rooms: [{ roomTypeId: roomDlxId, quantity: 1, adults: 1, children: 0 }],
          }),
      ),
    );

    const successes = competing.filter((r) => r.status === 201).length;
    const conflicts = competing.filter((r) => r.status === 409).length;

    expect(successes).toBe(5);
    expect(conflicts).toBe(5);

    const rows = await prisma.inventoryDay.findMany({
      where: {
        tenantId: tenantAId,
        propertyId: propAId,
        roomTypeId: roomDlxId,
        inventoryDate: {
          gte: new Date('2026-12-26T00:00:00.000Z'),
          lte: new Date('2026-12-27T00:00:00.000Z'),
        },
      },
    });
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.reservedRooms === 5 && r.availableRooms === 0)).toBe(true);
  });
});

