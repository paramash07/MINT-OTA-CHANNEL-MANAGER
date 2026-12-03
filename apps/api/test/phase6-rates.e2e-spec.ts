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

describe('Phase 6 Centralized Rate Management (e2e)', () => {
  let app: INestApplication | undefined;
  let prisma: PrismaService;

  const suffix = Date.now().toString();
  const createdTenantIds: string[] = [];

  let tenantAToken = '';
  let tenantAProp1Id = '';
  let tenantAProp2Id = '';
  let tenantARoomTypeId = '';
  let tenantARatePlanId = '';
  let tenantAStaffToken = '';
  let tenantAManagerProp1Token = '';

  let tenantBToken = '';
  let tenantBPropId = '';
  let tenantBRatePlanId = '';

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
        tenantName: `Rates Hotel A ${suffix}`,
        fullName: 'Owner A',
        email: `p6-owner-a-${suffix}@mint-test.local`,
        password: 'StrongPassA#2026',
        propertyName: 'Rates Resort A',
        propertyType: 'RESORT',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
        countryCode: 'IN',
        city: 'Goa',
      })
      .expect(201);
    createdTenantIds.push(regA.body.user.tenantId);
    tenantAToken = regA.body.accessToken;
    tenantAProp1Id = regA.body.user.propertyIds[0];

    const prop2 = await request(app.getHttpServer())
      .post('/api/v1/properties')
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({
        name: 'Rates Annex A2',
        propertyType: 'HOTEL',
        timezone: 'Asia/Kolkata',
        currency: 'USD',
        countryCode: 'US',
        city: 'New York',
      })
      .expect(201);
    tenantAProp2Id = prop2.body.id;

    const rtA = await request(app.getHttpServer())
      .post(`/api/v1/properties/${tenantAProp1Id}/room-types`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({
        code: 'DLX',
        name: 'Deluxe Room',
        totalPhysicalRooms: 10,
        defaultBaseRate: 5000,
      })
      .expect(201);
    tenantARoomTypeId = rtA.body.id;

    await request(app.getHttpServer())
      .post('/api/v1/users')
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({
        email: `p6-staff-a-${suffix}@mint-test.local`,
        fullName: 'Staff A',
        password: 'StaffPassword#2026',
        role: 'STAFF',
        propertyIds: [tenantAProp1Id],
      })
      .expect(201);

    const staffLogin = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: `p6-staff-a-${suffix}@mint-test.local`, password: 'StaffPassword#2026' })
      .expect(200);
    tenantAStaffToken = staffLogin.body.accessToken;

    await request(app.getHttpServer())
      .post('/api/v1/users')
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({
        email: `p6-mgr-a-${suffix}@mint-test.local`,
        fullName: 'Manager A1',
        password: 'MgrPassword#2026',
        role: 'PROPERTY_MANAGER',
        propertyIds: [tenantAProp1Id],
      })
      .expect(201);

    const mgrLogin = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: `p6-mgr-a-${suffix}@mint-test.local`, password: 'MgrPassword#2026' })
      .expect(200);
    tenantAManagerProp1Token = mgrLogin.body.accessToken;

    const regB = await request(app.getHttpServer())
      .post('/api/v1/auth/register-hotel')
      .send({
        tenantName: `Rates Hotel B ${suffix}`,
        fullName: 'Owner B',
        email: `p6-owner-b-${suffix}@mint-test.local`,
        password: 'StrongPassB#2026',
        propertyName: 'Rates Hotel B',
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

    const rpB = await request(app.getHttpServer())
      .post(`/api/v1/properties/${tenantBPropId}/rate-plans`)
      .set('Authorization', `Bearer ${tenantBToken}`)
      .send({
        code: 'BAR',
        name: 'Best Available Rate',
        mealPlan: 'ROOM_ONLY',
      })
      .expect(201);
    tenantBRatePlanId = rpB.body.id;
  });

  afterAll(async () => {
    if (prisma && createdTenantIds.length > 0) {
      await prisma.rateIdempotencyKey.deleteMany({
        where: { tenantId: { in: createdTenantIds } },
      });
      await prisma.auditLog.deleteMany({ where: { tenantId: { in: createdTenantIds } } });
      await prisma.tenant.deleteMany({ where: { id: { in: createdTenantIds } } });
    }
    if (app) {
      await app.close();
    }
  });

  it('creates, updates, and toggles rate plans while rejecting duplicate codes', async () => {
    const rp = await request(app!.getHttpServer())
      .post(`/api/v1/properties/${tenantAProp1Id}/rate-plans`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({
        code: 'BB',
        name: 'Bed & Breakfast',
        mealPlan: 'BREAKFAST_INCLUDED',
        roomTypeId: tenantARoomTypeId,
      })
      .expect(201);
    tenantARatePlanId = rp.body.id;
    expect(rp.body.mealPlan).toBe('BREAKFAST_INCLUDED');

    // Duplicate code rejected
    await request(app!.getHttpServer())
      .post(`/api/v1/properties/${tenantAProp1Id}/rate-plans`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({
        code: 'BB',
        name: 'Duplicate BB',
        mealPlan: 'BREAKFAST_INCLUDED',
      })
      .expect(409);

    // Edit & deactivate/reactivate
    const updated = await request(app!.getHttpServer())
      .patch(`/api/v1/properties/${tenantAProp1Id}/rate-plans/${tenantARatePlanId}`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({ name: 'Bed & Breakfast Special', isActive: false })
      .expect(200);
    expect(updated.body.isActive).toBe(false);

    await request(app!.getHttpServer())
      .patch(`/api/v1/properties/${tenantAProp1Id}/rate-plans/${tenantARatePlanId}`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({ isActive: true })
      .expect(200);
  });

  it('enforces tenant isolation, UserPropertyAccess, and STAFF RBAC restrictions', async () => {
    // Tenant A cannot access Tenant B's rate plans
    await request(app!.getHttpServer())
      .get(`/api/v1/properties/${tenantBPropId}/rate-plans`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .expect(404);

    await request(app!.getHttpServer())
      .patch(`/api/v1/properties/${tenantBPropId}/rate-plans/${tenantBRatePlanId}`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({ name: 'Cross Tenant Hack' })
      .expect(404);

    // Manager assigned only to Prop 1 cannot create rate plan on Prop 2
    await request(app!.getHttpServer())
      .post(`/api/v1/properties/${tenantAProp2Id}/rate-plans`)
      .set('Authorization', `Bearer ${tenantAManagerProp1Token}`)
      .send({ code: 'HB', name: 'Half Board', mealPlan: 'HALF_BOARD' })
      .expect(403);

    // STAFF can read rates but cannot modify them
    await request(app!.getHttpServer())
      .get(
        `/api/v1/properties/${tenantAProp1Id}/rates?roomTypeId=${tenantARoomTypeId}&ratePlanId=${tenantARatePlanId}&from=2026-12-20&to=2026-12-21`,
      )
      .set('Authorization', `Bearer ${tenantAStaffToken}`)
      .expect(200);

    await request(app!.getHttpServer())
      .put(`/api/v1/properties/${tenantAProp1Id}/rates/day`)
      .set('Authorization', `Bearer ${tenantAStaffToken}`)
      .send({
        roomTypeId: tenantARoomTypeId,
        ratePlanId: tenantARatePlanId,
        rateDate: '2026-12-20',
        baseRate: 6000,
      })
      .expect(403);
  });

  it('validates positive rates, min/max bounds, and property currency consistency', async () => {
    // Negative rate
    await request(app!.getHttpServer())
      .put(`/api/v1/properties/${tenantAProp1Id}/rates/day`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({
        roomTypeId: tenantARoomTypeId,
        ratePlanId: tenantARatePlanId,
        rateDate: '2026-12-20',
        baseRate: -50,
      })
      .expect(400);

    // Mismatched currency (Prop 1 is INR, not USD)
    await request(app!.getHttpServer())
      .put(`/api/v1/properties/${tenantAProp1Id}/rates/day`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({
        roomTypeId: tenantARoomTypeId,
        ratePlanId: tenantARatePlanId,
        rateDate: '2026-12-20',
        baseRate: 5500,
        currency: 'USD',
      })
      .expect(400);

    // baseRate below minRate
    await request(app!.getHttpServer())
      .put(`/api/v1/properties/${tenantAProp1Id}/rates/day`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({
        roomTypeId: tenantARoomTypeId,
        ratePlanId: tenantARatePlanId,
        rateDate: '2026-12-20',
        baseRate: 3000,
        minRate: 4000,
        maxRate: 9000,
      })
      .expect(400);
  });

  it('rolls back bulk updates atomically, honors idempotency keys, and detects concurrent edits', async () => {
    // Set 2026-12-22 with minRate=4500
    const day1 = await request(app!.getHttpServer())
      .put(`/api/v1/properties/${tenantAProp1Id}/rates/day`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({
        roomTypeId: tenantARoomTypeId,
        ratePlanId: tenantARatePlanId,
        rateDate: '2026-12-22',
        baseRate: 6000,
        minRate: 4500,
        maxRate: 10000,
        reason: 'Initial weekend rate',
      })
      .expect(200);
    expect(day1.body.version).toBe(2);

    // Atomic bulk update 2026-12-22..2026-12-23 with baseRate=4000 (violates 12-22 minRate=4500) -> rolls back BOTH dates
    await request(app!.getHttpServer())
      .put(`/api/v1/properties/${tenantAProp1Id}/rates/bulk`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({
        roomTypeId: tenantARoomTypeId,
        ratePlanId: tenantARatePlanId,
        fromDate: '2026-12-22',
        toDate: '2026-12-23',
        baseRate: 4000,
      })
      .expect(400);

    const calAfterRollback = await request(app!.getHttpServer())
      .get(
        `/api/v1/properties/${tenantAProp1Id}/rates?roomTypeId=${tenantARoomTypeId}&ratePlanId=${tenantARatePlanId}&from=2026-12-22&to=2026-12-23`,
      )
      .set('Authorization', `Bearer ${tenantAToken}`)
      .expect(200);
    expect(calAfterRollback.body[0].baseRate).toBe(6000);
    expect(calAfterRollback.body[1].baseRate).toBe(5000);

    // Optimistic concurrency conflict: two edits with expectedVersion=2
    const edit1 = await request(app!.getHttpServer())
      .put(`/api/v1/properties/${tenantAProp1Id}/rates/day`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({
        roomTypeId: tenantARoomTypeId,
        ratePlanId: tenantARatePlanId,
        rateDate: '2026-12-22',
        baseRate: 6500,
        expectedVersion: 2,
        reason: 'Manager A edit',
      })
      .expect(200);
    expect(edit1.body.version).toBe(3);

    await request(app!.getHttpServer())
      .put(`/api/v1/properties/${tenantAProp1Id}/rates/day`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({
        roomTypeId: tenantARoomTypeId,
        ratePlanId: tenantARatePlanId,
        rateDate: '2026-12-22',
        baseRate: 7000,
        expectedVersion: 2,
        reason: 'Stale concurrent edit',
      })
      .expect(409);

    // Idempotency key deduplication
    const idemKey = `rate-idem-${suffix}`;
    const r1 = await request(app!.getHttpServer())
      .put(`/api/v1/properties/${tenantAProp1Id}/rates/day`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .set('idempotency-key', idemKey)
      .send({
        roomTypeId: tenantARoomTypeId,
        ratePlanId: tenantARatePlanId,
        rateDate: '2026-12-24',
        baseRate: 7200,
        reason: 'Holiday rate',
      })
      .expect(200);

    const r2 = await request(app!.getHttpServer())
      .put(`/api/v1/properties/${tenantAProp1Id}/rates/day`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .set('idempotency-key', idemKey)
      .send({
        roomTypeId: tenantARoomTypeId,
        ratePlanId: tenantARatePlanId,
        rateDate: '2026-12-24',
        baseRate: 7200,
        reason: 'Holiday rate',
      })
      .expect(200);
    expect(r2.body.version).toBe(r1.body.version);

    // Rate history records previous/new rate and reason
    const history = await request(app!.getHttpServer())
      .get(
        `/api/v1/properties/${tenantAProp1Id}/rates/history?roomTypeId=${tenantARoomTypeId}&ratePlanId=${tenantARatePlanId}`,
      )
      .set('Authorization', `Bearer ${tenantAToken}`)
      .expect(200);
    expect(history.body.total).toBeGreaterThanOrEqual(3);
    expect(history.body.items[0].newRate).toBe(7200);
    expect(history.body.items[0].reason).toBe('Holiday rate');
  });
});

