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

describe('Phase 4 Onboarding, Properties, RoomTypes & Subscriptions (e2e)', () => {
  let app: INestApplication | undefined;
  let prisma: PrismaService;

  const suffix = Date.now().toString();
  const createdTenantIds: string[] = [];

  let tenantAToken = '';
  let tenantAId = '';
  let tenantAProp1Id = '';
  let tenantAStaffToken = '';

  let tenantBToken = '';
  let tenantBId = '';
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
  });

  afterAll(async () => {
    if (prisma && createdTenantIds.length > 0) {
      await prisma.auditLog.deleteMany({ where: { tenantId: { in: createdTenantIds } } });
      await prisma.tenant.deleteMany({ where: { id: { in: createdTenantIds } } });
    }
    if (app) {
      await app.close();
    }
  });

  it('rejects privileged role injection during hotel registration and provisions Starter trial', async () => {
    await request(app!.getHttpServer())
      .post('/api/v1/auth/register-hotel')
      .send({
        tenantName: `Injected Role Hotel ${suffix}`,
        fullName: 'Attacker',
        email: `attacker-${suffix}@mint-test.local`,
        password: 'StrongPass#2026',
        role: 'MINT_MASTER_ADMIN',
        propertyName: 'Fake Prop',
        propertyType: 'HOTEL',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
        countryCode: 'IN',
        city: 'Delhi',
      })
      .expect(400);

    const regA = await request(app!.getHttpServer())
      .post('/api/v1/auth/register-hotel')
      .send({
        tenantName: `Phase4 Hotel A ${suffix}`,
        fullName: 'Owner A',
        email: `p4-owner-a-${suffix}@mint-test.local`,
        password: 'StrongPassA#2026',
        propertyName: 'Alpha Beach Resort',
        propertyType: 'RESORT',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
        countryCode: 'IN',
        city: 'Goa',
        address: 'Calangute Beach Rd',
        contactPhone: '+91-9999900001',
      })
      .expect(201);

    tenantAId = regA.body.user.tenantId;
    createdTenantIds.push(tenantAId);
    tenantAToken = regA.body.accessToken;
    tenantAProp1Id = regA.body.user.propertyIds[0];
    expect(regA.body.user.role).toBe('TENANT_OWNER');

    const regB = await request(app!.getHttpServer())
      .post('/api/v1/auth/register-hotel')
      .send({
        tenantName: `Phase4 Hotel B ${suffix}`,
        fullName: 'Owner B',
        email: `p4-owner-b-${suffix}@mint-test.local`,
        password: 'StrongPassB#2026',
        propertyName: 'Beta Heritage',
        propertyType: 'HOTEL',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
        countryCode: 'IN',
        city: 'Jaipur',
      })
      .expect(201);

    tenantBId = regB.body.user.tenantId;
    createdTenantIds.push(tenantBId);
    tenantBToken = regB.body.accessToken;
    tenantBPropId = regB.body.user.propertyIds[0];
  });

  it('scopes subscription records to authenticated tenant and enforces plan limits', async () => {
    const subA = await request(app!.getHttpServer())
      .get('/api/v1/subscription')
      .set('Authorization', `Bearer ${tenantAToken}`)
      .expect(200);

    expect(subA.body.tenantId).toBe(tenantAId);
    expect(subA.body.plan.code).toBe('STARTER');
    expect(subA.body.status).toBe('TRIAL');
    expect(subA.body.usage.propertiesCount).toBe(1);

    const subB = await request(app!.getHttpServer())
      .get('/api/v1/subscription')
      .set('Authorization', `Bearer ${tenantBToken}`)
      .expect(200);

    expect(subB.body.tenantId).toBe(tenantBId);
    expect(subB.body.id).not.toBe(subA.body.id);

    // Starter allows maxProperties = 2; adding 2nd succeeds, 3rd is blocked (403)
    await request(app!.getHttpServer())
      .post('/api/v1/properties')
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({
        name: 'Alpha City Hotel',
        propertyType: 'HOTEL',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
        countryCode: 'IN',
        city: 'Pune',
      })
      .expect(201);

    await request(app!.getHttpServer())
      .post('/api/v1/properties')
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({
        name: 'Alpha Third Property',
        propertyType: 'HOTEL',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
        countryCode: 'IN',
        city: 'Mumbai',
      })
      .expect(403);
  });

  it('supports property pagination/filtering and room type CRUD with duplicate code protection', async () => {
    const filtered = await request(app!.getHttpServer())
      .get('/api/v1/properties?search=Beach&page=1&limit=5')
      .set('Authorization', `Bearer ${tenantAToken}`)
      .expect(200);

    expect(filtered.body.total).toBe(1);
    expect(filtered.body.items[0].name).toBe('Alpha Beach Resort');

    const rt = await request(app!.getHttpServer())
      .post(`/api/v1/properties/${tenantAProp1Id}/room-types`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({
        code: 'DLX',
        name: 'Deluxe Ocean View',
        description: 'King bed with balcony',
        totalPhysicalRooms: 12,
        maxOccupancy: 3,
        maxAdults: 2,
        maxChildren: 1,
        defaultBaseRate: 5500,
      })
      .expect(201);

    expect(rt.body.code).toBe('DLX');
    expect(rt.body.description).toBe('King bed with balcony');

    // Duplicate room type code within same property must fail with 409
    await request(app!.getHttpServer())
      .post(`/api/v1/properties/${tenantAProp1Id}/room-types`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({
        code: 'DLX',
        name: 'Duplicate Deluxe',
        totalPhysicalRooms: 5,
        defaultBaseRate: 5000,
      })
      .expect(409);

    // Create room type in Tenant B for cross-tenant tests
    const rtB = await request(app!.getHttpServer())
      .post(`/api/v1/properties/${tenantBPropId}/room-types`)
      .set('Authorization', `Bearer ${tenantBToken}`)
      .send({
        code: 'STD',
        name: 'Standard Room',
        totalPhysicalRooms: 8,
        defaultBaseRate: 3000,
      })
      .expect(201);
    tenantBRoomTypeId = rtB.body.id;
  });

  it('enforces cross-tenant isolation and permission checks on properties and room types', async () => {
    // Tenant A cannot view, update, or deactivate Tenant B properties
    await request(app!.getHttpServer())
      .get(`/api/v1/properties/${tenantBPropId}`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .expect(404);

    await request(app!.getHttpServer())
      .patch(`/api/v1/properties/${tenantBPropId}`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({ name: 'Cross Tenant Hack' })
      .expect(404);

    await request(app!.getHttpServer())
      .delete(`/api/v1/properties/${tenantBPropId}`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .expect(404);

    // Tenant A cannot read, create, update, or deactivate Tenant B room types
    await request(app!.getHttpServer())
      .get(`/api/v1/properties/${tenantBPropId}/room-types`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .expect(404);

    await request(app!.getHttpServer())
      .patch(`/api/v1/properties/${tenantBPropId}/room-types/${tenantBRoomTypeId}`)
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({ name: 'Cross Tenant Room' })
      .expect(404);

    // Create STAFF user in Tenant A and verify write denials (403)
    await request(app!.getHttpServer())
      .post('/api/v1/users')
      .set('Authorization', `Bearer ${tenantAToken}`)
      .send({
        email: `p4-staff-a-${suffix}@mint-test.local`,
        fullName: 'Staff A',
        password: 'StaffPassword#2026',
        role: 'STAFF',
        propertyIds: [tenantAProp1Id],
      })
      .expect(201);

    const staffLogin = await request(app!.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: `p4-staff-a-${suffix}@mint-test.local`, password: 'StaffPassword#2026' })
      .expect(200);
    tenantAStaffToken = staffLogin.body.accessToken;

    await request(app!.getHttpServer())
      .patch(`/api/v1/properties/${tenantAProp1Id}`)
      .set('Authorization', `Bearer ${tenantAStaffToken}`)
      .send({ name: 'Staff Cannot Edit' })
      .expect(403);

    await request(app!.getHttpServer())
      .post(`/api/v1/properties/${tenantAProp1Id}/room-types`)
      .set('Authorization', `Bearer ${tenantAStaffToken}`)
      .send({
        code: 'NOPE',
        name: 'Unauthorized Room',
        totalPhysicalRooms: 2,
        defaultBaseRate: 1000,
      })
      .expect(403);
  });
});

