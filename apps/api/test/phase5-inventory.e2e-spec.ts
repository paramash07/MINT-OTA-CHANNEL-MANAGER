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

describe('Phase 5 Centralized Inventory & Concurrency (e2e)', () => {
  let app: INestApplication | undefined;
  let prisma: PrismaService;

  const suffix = Date.now().toString();
  const createdTenantIds: string[] = [];

  let tenantAToken = '';
  let tenantAPropId = '';
  let tenantARoomTypeId = '';
  let tenantAStaffToken = '';

  let tenantBToken = '';
  let tenantBPropId = '';
  let tenantBRoomTypeId = '';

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

    const regA = await request(app.getHttpServer())
      .post('/api/v1/auth/register-hotel')
      .send({
        tenantName: `Inv Hotel A ${suffix}`,
        fullName: 'Owner A',
        email: `p5-owner-a-${suffix}@mint-test.local`,
        password: 'StrongPassA#2026',
        propertyName: 'Inv Resort A',
        propertyType: 'RESORT',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
        countryCode: 'IN',
        city: 'Goa',
      })
      .expect(201);
    createdTenantIds.push(regA.body.user.tenantId);
    tenantAToken = regA.body.accessToken;
    tenantAPropId = regA.body.user.propertyIds[0];

    const rtA = await request(app.getHttpServer())
      .post(`/api/v1/properties/${tenantAPropId}/room-types`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({
        code: 'DLX',
        name: 'Deluxe Room',
        totalPhysicalRooms: 10,
        defaultBaseRate: 5000,
      })
      .expect(201);
    tenantARoomTypeId = rtA.body.id;

    // Create STAFF user (can read inventory, cannot modify)
    await request(app.getHttpServer())
      .post('/api/v1/users')
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({
        email: `p5-staff-a-${suffix}@mint-test.local`,
        fullName: 'Staff A',
        password: 'StaffPassword#2026',
        role: 'STAFF',
        propertyIds: [tenantAPropId],
      })
      .expect(201);

    const staffLogin = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: `p5-staff-a-${suffix}@mint-test.local`, password: 'StaffPassword#2026' })
      .expect(200);
    tenantAStaffToken = staffLogin.body.accessToken;

    const regB = await request(app.getHttpServer())
      .post('/api/v1/auth/register-hotel')
      .send({
        tenantName: `Inv Hotel B ${suffix}`,
        fullName: 'Owner B',
        email: `p5-owner-b-${suffix}@mint-test.local`,
        password: 'StrongPassB#2026',
        propertyName: 'Inv Hotel B',
        propertyType: 'HOTEL',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
        countryCode: 'IN',
        city: 'Jaipur',
      })
      .expect(201);
    createdTenantIds.push(regB.body.user.tenantId);
    tenantBToken = regB.body.accessToken;
    tenantBPropId = regB.body.user.propertyIds[0];

    const rtB = await request(app.getHttpServer())
      .post(`/api/v1/properties/${tenantBPropId}/room-types`)
      .set('Authorization', `Bearer ${tenantBToken}`)
      .send({
        code: 'STD',
        name: 'Standard Room',
        totalPhysicalRooms: 5,
        defaultBaseRate: 3000,
      })
      .expect(201);
    tenantBRoomTypeId = rtB.body.id;
  });

  afterAll(async () => {
    if (prisma && createdTenantIds.length > 0) {
      await prisma.inventoryIdempotencyKey.deleteMany({
        where: { tenantId: { in: createdTenantIds } },
      });
      await prisma.auditLog.deleteMany({ where: { tenantId: { in: createdTenantIds } } });
      await prisma.tenant.deleteMany({ where: { id: { in: createdTenantIds } } });
    }
    if (app) {
      await app.close();
    }
  });

  it('enforces tenant isolation and RBAC on inventory endpoints', async () => {
    // Tenant A cannot read or modify Tenant B's inventory
    await request(app!.getHttpServer())
      .get(
        `/api/v1/properties/${tenantBPropId}/inventory?roomTypeId=${tenantBRoomTypeId}&from=2026-12-10&to=2026-12-12`,
      )
      .set('Authorization', `Bearer ${tenantAToken}`)
      .expect(404);

    await request(app!.getHttpServer())
      .put(`/api/v1/properties/${tenantBPropId}/inventory/day`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({
        roomTypeId: tenantBRoomTypeId,
        inventoryDate: '2026-12-10',
        totalRooms: 4,
      })
      .expect(404);

    // STAFF can read inventory but cannot modify it
    await request(app!.getHttpServer())
      .get(
        `/api/v1/properties/${tenantAPropId}/inventory?roomTypeId=${tenantARoomTypeId}&from=2026-12-10&to=2026-12-12`,
      )
      .set('Authorization', `Bearer ${tenantAStaffToken}`)
      .expect(200);

    await request(app!.getHttpServer())
      .put(`/api/v1/properties/${tenantAPropId}/inventory/day`)
      .set('Authorization', `Bearer ${tenantAStaffToken}`)
      .send({
        roomTypeId: tenantARoomTypeId,
        inventoryDate: '2026-12-10',
        totalRooms: 8,
      })
      .expect(403);
  });

  it('rejects negative inventory and releasing more rooms than blocked', async () => {
    await request(app!.getHttpServer())
      .put(`/api/v1/properties/${tenantAPropId}/inventory/day`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({
        roomTypeId: tenantARoomTypeId,
        inventoryDate: '2026-12-11',
        totalRooms: -1,
      })
      .expect(400);

    await request(app!.getHttpServer())
      .post(`/api/v1/properties/${tenantAPropId}/inventory/block`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({
        roomTypeId: tenantARoomTypeId,
        fromDate: '2026-12-11',
        toDate: '2026-12-11',
        action: 'RELEASE',
        rooms: 1,
      })
      .expect(409);
  });

  it('prevents lost updates under 10 concurrent relative adjustments', async () => {
    const targetDate = '2026-12-15';
    // Initialize day with 10 rooms
    await request(app!.getHttpServer())
      .put(`/api/v1/properties/${tenantAPropId}/inventory/day`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({
        roomTypeId: tenantARoomTypeId,
        inventoryDate: targetDate,
        totalRooms: 10,
      })
      .expect(200);

    // Fire 10 simultaneous delta = -1 adjustments
    const requests = Array.from({ length: 10 }, () =>
      request(app!.getHttpServer())
        .post(`/api/v1/properties/${tenantAPropId}/inventory/adjust`)
        .set('Authorization', `Bearer ${tenantAToken}`)
        .send({
          roomTypeId: tenantARoomTypeId,
          fromDate: targetDate,
          toDate: targetDate,
          delta: -1,
        }),
    );

    const results = await Promise.all(requests);
    expect(results.every((r) => r.status === 201)).toBe(true);

    const cal = await request(app!.getHttpServer())
      .get(
        `/api/v1/properties/${tenantAPropId}/inventory?roomTypeId=${tenantARoomTypeId}&from=${targetDate}&to=${targetDate}`,
      )
      .set('Authorization', `Bearer ${tenantAToken}`)
      .expect(200);

    expect(cal.body[0].totalRooms).toBe(0);
    expect(cal.body[0].availableRooms).toBe(0);
  });

  it('prevents over-allocation under concurrent room blocking requests', async () => {
    const targetDate = '2026-12-16';
    await request(app!.getHttpServer())
      .put(`/api/v1/properties/${tenantAPropId}/inventory/day`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({
        roomTypeId: tenantARoomTypeId,
        inventoryDate: targetDate,
        totalRooms: 3,
      })
      .expect(200);

    // Fire 6 simultaneous requests to block 1 room each (only 3 should succeed)
    const requests = Array.from({ length: 6 }, () =>
      request(app!.getHttpServer())
        .post(`/api/v1/properties/${tenantAPropId}/inventory/block`)
        .set('Authorization', `Bearer ${tenantAToken}`)
        .send({
          roomTypeId: tenantARoomTypeId,
          fromDate: targetDate,
          toDate: targetDate,
          action: 'BLOCK',
          rooms: 1,
        }),
    );

    const results = await Promise.all(requests);
    const successes = results.filter((r) => r.status === 201).length;
    const conflicts = results.filter((r) => r.status === 409).length;

    expect(successes).toBe(3);
    expect(conflicts).toBe(3);

    const cal = await request(app!.getHttpServer())
      .get(
        `/api/v1/properties/${tenantAPropId}/inventory?roomTypeId=${tenantARoomTypeId}&from=${targetDate}&to=${targetDate}`,
      )
      .set('Authorization', `Bearer ${tenantAToken}`)
      .expect(200);

    expect(cal.body[0].blockedRooms).toBe(3);
    expect(cal.body[0].availableRooms).toBe(0);
    expect(cal.body[0].availableRooms).toBeLessThanOrEqual(cal.body[0].totalRooms);
  });

  it('rolls back atomic bulk updates on partial conflict and honors idempotency keys', async () => {
    // 2026-12-16 currently has 3 blockedRooms. Bulk-setting totalRooms=2 across 12-16..12-17 must roll back BOTH dates.
    await request(app!.getHttpServer())
      .put(`/api/v1/properties/${tenantAPropId}/inventory/bulk`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({
        roomTypeId: tenantARoomTypeId,
        fromDate: '2026-12-16',
        toDate: '2026-12-17',
        totalRooms: 2,
      })
      .expect(409);

    const cal = await request(app!.getHttpServer())
      .get(
        `/api/v1/properties/${tenantAPropId}/inventory?roomTypeId=${tenantARoomTypeId}&from=2026-12-16&to=2026-12-17`,
      )
      .set('Authorization', `Bearer ${tenantAToken}`)
      .expect(200);

    expect(cal.body[0].totalRooms).toBe(3);
    expect(cal.body[1].totalRooms).toBe(10);

    // Idempotency key prevents duplicate block execution
    const idemKey = `idem-${suffix}`;
    await request(app!.getHttpServer())
      .post(`/api/v1/properties/${tenantAPropId}/inventory/block`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .set('idempotency-key', idemKey)
      .send({
        roomTypeId: tenantARoomTypeId,
        fromDate: '2026-12-18',
        toDate: '2026-12-18',
        action: 'BLOCK',
        rooms: 2,
      })
      .expect(201);

    await request(app!.getHttpServer())
      .post(`/api/v1/properties/${tenantAPropId}/inventory/block`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .set('idempotency-key', idemKey)
      .send({
        roomTypeId: tenantARoomTypeId,
        fromDate: '2026-12-18',
        toDate: '2026-12-18',
        action: 'BLOCK',
        rooms: 2,
      })
      .expect(201);

    const calIdem = await request(app!.getHttpServer())
      .get(
        `/api/v1/properties/${tenantAPropId}/inventory?roomTypeId=${tenantARoomTypeId}&from=2026-12-18&to=2026-12-18`,
      )
      .set('Authorization', `Bearer ${tenantAToken}`)
      .expect(200);

    expect(calIdem.body[0].blockedRooms).toBe(2);
    expect(calIdem.body[0].availableRooms).toBe(8);

    // Audit history records inventory mutations
    const history = await request(app!.getHttpServer())
      .get(`/api/v1/properties/${tenantAPropId}/inventory/history`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .expect(200);

    expect(history.body.total).toBeGreaterThan(0);
  });
});

