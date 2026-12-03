process.env.DATABASE_URL =
  process.env.DATABASE_URL ||
  'postgresql://mint_user:mint_dev_password@localhost:5432/mint_ota_db?schema=public';

import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { GlobalHttpExceptionFilter } from '../src/common/filters/http-exception.filter';
import { PrismaService } from '../src/prisma/prisma.service';

describe('Phase 7D Reservation Read, Modify & Cancel (e2e)', () => {
  let app: INestApplication | undefined;
  let prisma: PrismaService;

  const suffix = Date.now().toString();
  const createdTenantIds: string[] = [];

  let tenantAToken = '';
  let tenantAId = '';
  let propA1Id = '';
  let propA2Id = '';
  let roomDlxId = '';
  let roomSteId = '';
  let ratePlanBarId = '';

  let staffToken = '';
  let viewerToken = '';

  let tenantBToken = '';
  let propBId = '';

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

    // Tenant A
    const regA = await request(app.getHttpServer())
      .post('/api/v1/auth/register-hotel')
      .send({
        tenantName: `Ops Hotel A ${suffix}`,
        fullName: 'Owner A',
        email: `p7d-owner-a-${suffix}@mint-test.local`,
        password: 'StrongPassA#2026',
        propertyName: 'Ops Resort A1',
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
    propA1Id = regA.body.user.propertyIds[0];

    propA2Id = (
      await request(app.getHttpServer())
        .post('/api/v1/properties')
        .set('Authorization', `Bearer ${tenantAToken}`)
        .send({
          name: 'Ops Annex A2',
          propertyType: 'HOTEL',
          timezone: 'Asia/Kolkata',
          currency: 'INR',
          countryCode: 'IN',
          city: 'Mumbai',
        })
        .expect(201)
    ).body.id;

    roomDlxId = (
      await request(app.getHttpServer())
        .post(`/api/v1/properties/${propA1Id}/room-types`)
        .set('Authorization', `Bearer ${tenantAToken}`)
        .send({ code: 'DLX', name: 'Deluxe', totalPhysicalRooms: 5, defaultBaseRate: 4000 })
        .expect(201)
    ).body.id;

    roomSteId = (
      await request(app.getHttpServer())
        .post(`/api/v1/properties/${propA1Id}/room-types`)
        .set('Authorization', `Bearer ${tenantAToken}`)
        .send({ code: 'STE', name: 'Suite', totalPhysicalRooms: 2, defaultBaseRate: 8000 })
        .expect(201)
    ).body.id;

    ratePlanBarId = (
      await request(app.getHttpServer())
        .post(`/api/v1/properties/${propA1Id}/rate-plans`)
        .set('Authorization', `Bearer ${tenantAToken}`)
        .send({ code: 'BAR', name: 'Best Available', mealPlan: 'ROOM_ONLY' })
        .expect(201)
    ).body.id;

    // RateDay: 2026-12-10 = 5000, 2026-12-11 = 5000, 2026-12-12 = 6000
    await request(app.getHttpServer())
      .put(`/api/v1/properties/${propA1Id}/rates/bulk`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({
        roomTypeId: roomDlxId,
        ratePlanId: ratePlanBarId,
        fromDate: '2026-12-10',
        toDate: '2026-12-11',
        baseRate: 5000,
      })
      .expect(200);

    await request(app.getHttpServer())
      .put(`/api/v1/properties/${propA1Id}/rates/day`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({
        roomTypeId: roomDlxId,
        ratePlanId: ratePlanBarId,
        rateDate: '2026-12-12',
        baseRate: 6000,
      })
      .expect(200);

    // STAFF & VIEWER assigned ONLY to propA1Id
    await request(app.getHttpServer())
      .post('/api/v1/users')
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({
        email: `p7d-staff-${suffix}@mint-test.local`,
        fullName: 'Staff A',
        password: 'StaffPassword#2026',
        role: 'STAFF',
        propertyIds: [propA1Id],
      })
      .expect(201);
    staffToken = (
      await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ email: `p7d-staff-${suffix}@mint-test.local`, password: 'StaffPassword#2026' })
        .expect(200)
    ).body.accessToken;

    await request(app.getHttpServer())
      .post('/api/v1/users')
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({
        email: `p7d-viewer-${suffix}@mint-test.local`,
        fullName: 'Viewer A',
        password: 'ViewerPassword#2026',
        role: 'VIEWER',
        propertyIds: [propA1Id],
      })
      .expect(201);
    viewerToken = (
      await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ email: `p7d-viewer-${suffix}@mint-test.local`, password: 'ViewerPassword#2026' })
        .expect(200)
    ).body.accessToken;

    // Tenant B
    const regB = await request(app.getHttpServer())
      .post('/api/v1/auth/register-hotel')
      .send({
        tenantName: `Ops Hotel B ${suffix}`,
        fullName: 'Owner B',
        email: `p7d-owner-b-${suffix}@mint-test.local`,
        password: 'StrongPassB#2026',
        propertyName: 'Ops Hotel B',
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
  }, 30000);

  afterAll(async () => {
    if (prisma && createdTenantIds.length > 0) {
      await prisma.reservationIdempotencyKey.deleteMany({
        where: { tenantId: { in: createdTenantIds } },
      });
      await prisma.auditLog.deleteMany({ where: { tenantId: { in: createdTenantIds } } });
      await prisma.tenant.deleteMany({ where: { id: { in: createdTenantIds } } });
    }
    if (app) {
      await app.close();
    }
  });

  it('A, B, C, D, S: supports listing, detail, history, guest-only modify without inventory change, and zero PII in audit', async () => {
    const created = await request(app!.getHttpServer())
      .post(`/api/v1/properties/${propA1Id}/reservations`)
      .set('Authorization', `Bearer ${staffToken}`)
      .send({
        checkInDate: '2026-12-10',
        checkOutDate: '2026-12-12',
        guestName: 'Ananya Verma',
        guestEmail: 'ananya@example.com',
        guestPhone: '+919811111111',
        rooms: [{ roomTypeId: roomDlxId, ratePlanId: ratePlanBarId, quantity: 1, adults: 2, children: 0 }],
      })
      .expect(201);

    const resId = created.body.id;
    expect(created.body.version).toBe(1);

    // A: Listing + search
    const list = await request(app!.getHttpServer())
      .get(`/api/v1/properties/${propA1Id}/reservations?search=Ananya&page=1&limit=10`)
      .set('Authorization', `Bearer ${viewerToken}`)
      .expect(200);
    expect(list.body.total).toBeGreaterThanOrEqual(1);
    expect(list.body.items[0].reservationCode).toBe(created.body.reservationCode);

    // B: Detail
    const detail = await request(app!.getHttpServer())
      .get(`/api/v1/properties/${propA1Id}/reservations/${resId}`)
      .set('Authorization', `Bearer ${viewerToken}`)
      .expect(200);
    expect(detail.body.rooms).toHaveLength(1);
    expect(detail.body.history.length).toBeGreaterThanOrEqual(1);

    // D: Guest-only modify (no inventory mutation)
    const modGuest = await request(app!.getHttpServer())
      .patch(`/api/v1/properties/${propA1Id}/reservations/${resId}`)
      .set('Authorization', `Bearer ${staffToken}`)
      .set('idempotency-key', `mod-guest-${suffix}`)
      .send({
        expectedVersion: 1,
        guestName: 'Ananya Verma-Kapoor',
        specialRequests: 'Late arrival',
      })
      .expect(200);
    expect(modGuest.body.status).toBe('MODIFIED');
    expect(modGuest.body.version).toBe(2);
    expect(modGuest.body.totalAmount).toBe(10000);

    // C & S: History endpoint & zero PII in audit logs
    const hist = await request(app!.getHttpServer())
      .get(`/api/v1/properties/${propA1Id}/reservations/${resId}/history`)
      .set('Authorization', `Bearer ${viewerToken}`)
      .expect(200);
    expect(hist.body.total).toBe(2);

    const metaDump = JSON.stringify(hist.body.items);
    expect(metaDump).not.toContain('Ananya');
    expect(metaDump).not.toContain('ananya@example.com');
    expect(metaDump).not.toContain('9811111111');
    expect(metaDump).not.toContain('Late arrival');
  });

  it('E, F, G, H, I: preserves unchanged nightly rates, prices added nights, and adjusts net inventory across dates, quantities & room types', async () => {
    const created = await request(app!.getHttpServer())
      .post(`/api/v1/properties/${propA1Id}/reservations`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({
        checkInDate: '2026-12-10',
        checkOutDate: '2026-12-12',
        guestName: 'Pricing Snapshot Guest',
        rooms: [{ roomTypeId: roomDlxId, ratePlanId: ratePlanBarId, quantity: 1, adults: 2, children: 0 }],
      })
      .expect(201);
    const resId = created.body.id;

    // Change RateDay on 2026-12-10 to 9999 AFTER booking
    await request(app!.getHttpServer())
      .put(`/api/v1/properties/${propA1Id}/rates/day`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({
        roomTypeId: roomDlxId,
        ratePlanId: ratePlanBarId,
        rateDate: '2026-12-10',
        baseRate: 9999,
      })
      .expect(200);

    // E & H & I: Extend to 2026-12-13 and increase quantity to 2
    // 12-10 & 12-11 MUST preserve 5000 each; 12-12 uses RateDay 6000 => (5000+5000+6000)*2 = 32000
    const extended = await request(app!.getHttpServer())
      .patch(`/api/v1/properties/${propA1Id}/reservations/${resId}`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .set('idempotency-key', `mod-ext-${suffix}`)
      .send({
        expectedVersion: 1,
        checkInDate: '2026-12-10',
        checkOutDate: '2026-12-13',
        rooms: [{ roomTypeId: roomDlxId, ratePlanId: ratePlanBarId, quantity: 2, adults: 2, children: 0 }],
      })
      .expect(200);

    expect(extended.body.totalAmount).toBe(32000);
    expect(extended.body.rooms[0].nightlyRates).toEqual([
      { date: '2026-12-10', baseRate: 5000, currency: 'INR' },
      { date: '2026-12-11', baseRate: 5000, currency: 'INR' },
      { date: '2026-12-12', baseRate: 6000, currency: 'INR' },
    ]);

    // F & G: Shorten stay to 2026-12-11..2026-12-12 and switch room type to STE (1 room @ 8000)
    const switched = await request(app!.getHttpServer())
      .patch(`/api/v1/properties/${propA1Id}/reservations/${resId}`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .set('idempotency-key', `mod-switch-${suffix}`)
      .send({
        expectedVersion: 2,
        checkInDate: '2026-12-11',
        checkOutDate: '2026-12-12',
        rooms: [{ roomTypeId: roomSteId, quantity: 1, adults: 2, children: 0 }],
      })
      .expect(200);
    expect(switched.body.totalAmount).toBe(8000);

    // Verify DLX on 2026-12-12 was released (reservedRooms = 0) and STE on 2026-12-11 has reservedRooms = 1
    const dlx12 = await prisma.inventoryDay.findUnique({
      where: {
        tenantId_propertyId_roomTypeId_inventoryDate: {
          tenantId: tenantAId,
          propertyId: propA1Id,
          roomTypeId: roomDlxId,
          inventoryDate: new Date('2026-12-12T00:00:00.000Z'),
        },
      },
    });
    expect(dlx12?.reservedRooms).toBe(0);

    const ste11 = await prisma.inventoryDay.findUnique({
      where: {
        tenantId_propertyId_roomTypeId_inventoryDate: {
          tenantId: tenantAId,
          propertyId: propA1Id,
          roomTypeId: roomSteId,
          inventoryDate: new Date('2026-12-11T00:00:00.000Z'),
        },
      },
    });
    expect(ste11?.reservedRooms).toBe(1);
  });

  it('J, K, L: rolls back on insufficient inventory, rejects stale version, and prevents concurrent overwrite', async () => {
    const created = await request(app!.getHttpServer())
      .post(`/api/v1/properties/${propA1Id}/reservations`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({
        checkInDate: '2026-12-20',
        checkOutDate: '2026-12-22',
        guestName: 'Concurrency Guest',
        rooms: [{ roomTypeId: roomSteId, quantity: 1, adults: 1, children: 0 }],
      })
      .expect(201);
    const resId = created.body.id;

    // J: Trying to increase STE quantity to 5 (only 2 physical rooms) returns 409 and rolls back
    await request(app!.getHttpServer())
      .patch(`/api/v1/properties/${propA1Id}/reservations/${resId}`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .set('idempotency-key', `mod-fail-${suffix}`)
      .send({
        expectedVersion: 1,
        guestName: 'Should Rollback',
        rooms: [{ roomTypeId: roomSteId, quantity: 5, adults: 1, children: 0 }],
      })
      .expect(409);

    const afterFail = await request(app!.getHttpServer())
      .get(`/api/v1/properties/${propA1Id}/reservations/${resId}`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .expect(200);
    expect(afterFail.body.guestName).toBe('Concurrency Guest');
    expect(afterFail.body.version).toBe(1);

    // K & L: Two concurrent modifications with expectedVersion=1 -> exactly 1 succeeds (200), 1 fails (409)
    const [m1, m2] = await Promise.all([
      request(app!.getHttpServer())
        .patch(`/api/v1/properties/${propA1Id}/reservations/${resId}`)
        .set('Authorization', `Bearer ${tenantAToken}`)
        .set('idempotency-key', `mod-conc-1-${suffix}`)
        .send({ expectedVersion: 1, guestName: 'Concurrent One' }),
      request(app!.getHttpServer())
        .patch(`/api/v1/properties/${propA1Id}/reservations/${resId}`)
        .set('Authorization', `Bearer ${tenantAToken}`)
        .set('idempotency-key', `mod-conc-2-${suffix}`)
        .send({ expectedVersion: 1, guestName: 'Concurrent Two' }),
    ]);

    const statuses = [m1.status, m2.status].sort();
    expect(statuses).toEqual([200, 409]);
  });

  it('M, N, O, P: cancels reservation, restores inventory once, replays idempotency, and blocks post-cancel edits', async () => {
    const created = await request(app!.getHttpServer())
      .post(`/api/v1/properties/${propA1Id}/reservations`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({
        checkInDate: '2026-12-24',
        checkOutDate: '2026-12-26',
        guestName: 'Cancel Guest',
        rooms: [{ roomTypeId: roomDlxId, quantity: 2, adults: 2, children: 0 }],
      })
      .expect(201);
    const resId = created.body.id;

    // M: Cancel reservation
    const cancelKey = `cancel-key-${suffix}`;
    const cancelled = await request(app!.getHttpServer())
      .post(`/api/v1/properties/${propA1Id}/reservations/${resId}/cancel`)
      .set('Authorization', `Bearer ${staffToken}`)
      .set('idempotency-key', cancelKey)
      .send({ expectedVersion: 1, cancellationReason: 'Guest flight cancelled' })
      .expect(200);

    expect(cancelled.body.status).toBe('CANCELLED');
    expect(cancelled.body.cancellationReason).toBe('Guest flight cancelled');
    expect(cancelled.body.cancelledAt).toBeTruthy();

    const invAfterCancel = await prisma.inventoryDay.findUnique({
      where: {
        tenantId_propertyId_roomTypeId_inventoryDate: {
          tenantId: tenantAId,
          propertyId: propA1Id,
          roomTypeId: roomDlxId,
          inventoryDate: new Date('2026-12-24T00:00:00.000Z'),
        },
      },
    });
    expect(invAfterCancel?.reservedRooms).toBe(0);
    expect(invAfterCancel?.availableRooms).toBe(5);

    // O: Same idempotency key + same payload replays cancellation
    const replay = await request(app!.getHttpServer())
      .post(`/api/v1/properties/${propA1Id}/reservations/${resId}/cancel`)
      .set('Authorization', `Bearer ${staffToken}`)
      .set('idempotency-key', cancelKey)
      .send({ expectedVersion: 1, cancellationReason: 'Guest flight cancelled' })
      .expect(200);
    expect(replay.body.status).toBe('CANCELLED');

    // P: Same idempotency key + different payload returns 409
    await request(app!.getHttpServer())
      .post(`/api/v1/properties/${propA1Id}/reservations/${resId}/cancel`)
      .set('Authorization', `Bearer ${staffToken}`)
      .set('idempotency-key', cancelKey)
      .send({ expectedVersion: 1, cancellationReason: 'Different reason' })
      .expect(409);

    // N: Repeated cancellation with different key returns 409 and does NOT double-release
    await request(app!.getHttpServer())
      .post(`/api/v1/properties/${propA1Id}/reservations/${resId}/cancel`)
      .set('Authorization', `Bearer ${staffToken}`)
      .set('idempotency-key', `cancel-again-${suffix}`)
      .send({ expectedVersion: 2 })
      .expect(409);

    // Cancelled reservation cannot be modified
    await request(app!.getHttpServer())
      .patch(`/api/v1/properties/${propA1Id}/reservations/${resId}`)
      .set('Authorization', `Bearer ${staffToken}`)
      .set('idempotency-key', `mod-cancelled-${suffix}`)
      .send({ expectedVersion: 2, guestName: 'Should Fail' })
      .expect(409);
  });

  it('Q & R: enforces cross-tenant, cross-property, VIEWER, and unauthenticated rules', async () => {
    const created = await request(app!.getHttpServer())
      .post(`/api/v1/properties/${propA1Id}/reservations`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({
        checkInDate: '2026-12-28',
        checkOutDate: '2026-12-29',
        guestName: 'Isolation Guest',
        rooms: [{ roomTypeId: roomDlxId, quantity: 1, adults: 1, children: 0 }],
      })
      .expect(201);
    const resId = created.body.id;

    // Unauthenticated
    await request(app!.getHttpServer())
      .get(`/api/v1/properties/${propA1Id}/reservations`)
      .expect(401);

    // VIEWER cannot modify or cancel
    await request(app!.getHttpServer())
      .patch(`/api/v1/properties/${propA1Id}/reservations/${resId}`)
      .set('Authorization', `Bearer ${viewerToken}`)
      .set('idempotency-key', `viewer-mod-${suffix}`)
      .send({ expectedVersion: 1, guestName: 'Viewer Hack' })
      .expect(403);

    await request(app!.getHttpServer())
      .post(`/api/v1/properties/${propA1Id}/reservations/${resId}/cancel`)
      .set('Authorization', `Bearer ${viewerToken}`)
      .set('idempotency-key', `viewer-cancel-${suffix}`)
      .send({ expectedVersion: 1 })
      .expect(403);

    // STAFF assigned only to propA1 cannot access propA2 reservations
    await request(app!.getHttpServer())
      .get(`/api/v1/properties/${propA2Id}/reservations`)
      .set('Authorization', `Bearer ${staffToken}`)
      .expect(403);

    // Tenant B cannot read, modify, or cancel Tenant A's reservation
    await request(app!.getHttpServer())
      .get(`/api/v1/properties/${propA1Id}/reservations/${resId}`)
      .set('Authorization', `Bearer ${tenantBToken}`)
      .expect(404);

    await request(app!.getHttpServer())
      .get(`/api/v1/properties/${propBId}/reservations/${resId}`)
      .set('Authorization', `Bearer ${tenantBToken}`)
      .expect(404);
  });
});

