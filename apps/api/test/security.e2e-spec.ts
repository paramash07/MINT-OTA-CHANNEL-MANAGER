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

describe('Phase 3 Security, Auth, RBAC & Multi-Tenant Isolation (e2e)', () => {
  let app: INestApplication | undefined;
  let prisma: PrismaService;
  let passwordService: PasswordService;

  const suffix = Date.now().toString();
  const createdTenantIds: string[] = [];
  const createdUserIds: string[] = [];

  let hotelAAccessToken = '';
  let hotelARefreshCookie = '';
  let hotelAProp1Id = '';
  let hotelAProp2Id = '';
  let hotelAStaffToken = '';

  let hotelBAccessToken = '';
  let hotelBPropId = '';
  let hotelBRoomTypeId = '';

  let masterAdminToken = '';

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

    // Provision an isolated test Master Admin
    const masterHash = await passwordService.hashPassword('MasterAdminTestPass#2026');
    const masterEmail = `master-${suffix}@mint-test.local`;
    const masterUser = await prisma.user.create({
      data: {
        tenantId: null,
        email: masterEmail,
        fullName: 'Test Master Admin',
        passwordHash: masterHash,
        role: 'MINT_MASTER_ADMIN',
        isActive: true,
      },
    });
    createdUserIds.push(masterUser.id);

    const masterLogin = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: masterEmail, password: 'MasterAdminTestPass#2026' })
      .expect(200);
    masterAdminToken = masterLogin.body.accessToken;
  });

  afterAll(async () => {
    if (prisma) {
      if (createdUserIds.length > 0) {
        await prisma.auditLog.deleteMany({ where: { actorUserId: { in: createdUserIds } } });
        await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
      }
      if (createdTenantIds.length > 0) {
        await prisma.auditLog.deleteMany({ where: { tenantId: { in: createdTenantIds } } });
        await prisma.tenant.deleteMany({ where: { id: { in: createdTenantIds } } });
      }
    }
    if (app) {
      await app.close();
    }
  });

  it('registers Hotel A and Hotel B with isolated tenants and properties', async () => {
    const regA = await request(app!.getHttpServer())
      .post('/api/v1/auth/register-hotel')
      .send({
        tenantName: `Hotel A ${suffix}`,
        fullName: 'Owner A',
        email: `owner-a-${suffix}@mint-test.local`,
        password: 'StrongPassA#2026',
        propertyName: 'Hotel A Resort',
        propertyType: 'RESORT',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
        countryCode: 'IN',
        city: 'Goa',
      })
      .expect(201);

    createdTenantIds.push(regA.body.user.tenantId);
    hotelAAccessToken = regA.body.accessToken;
    hotelAProp1Id = regA.body.user.propertyIds[0];
    expect(regA.headers['set-cookie']).toBeDefined();
    hotelARefreshCookie = regA.headers['set-cookie'][0];

    const regB = await request(app!.getHttpServer())
      .post('/api/v1/auth/register-hotel')
      .send({
        tenantName: `Hotel B ${suffix}`,
        fullName: 'Owner B',
        email: `owner-b-${suffix}@mint-test.local`,
        password: 'StrongPassB#2026',
        propertyName: 'Hotel B Suites',
        propertyType: 'HOTEL',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
        countryCode: 'IN',
        city: 'Jaipur',
      })
      .expect(201);

    createdTenantIds.push(regB.body.user.tenantId);
    hotelBAccessToken = regB.body.accessToken;
    hotelBPropId = regB.body.user.propertyIds[0];

    const roomB = await request(app!.getHttpServer())
      .post(`/api/v1/properties/${hotelBPropId}/room-types`)
      .set('Authorization', `Bearer ${hotelBAccessToken}`)
      .send({
        code: 'SUITE',
        name: 'Royal Suite',
        totalPhysicalRooms: 5,
        defaultBaseRate: 9000,
      })
      .expect(201);
    hotelBRoomTypeId = roomB.body.id;
  });

  it('rejects unauthenticated access to protected endpoints', async () => {
    await request(app!.getHttpServer()).get('/api/v1/properties').expect(401);
    await request(app!.getHttpServer()).get('/api/v1/users').expect(401);
    await request(app!.getHttpServer()).get('/api/v1/admin/tenants').expect(401);
  });

  it('accepts valid login and rejects incorrect password without revealing email existence', async () => {
    const ok = await request(app!.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: `owner-a-${suffix}@mint-test.local`, password: 'StrongPassA#2026' })
      .expect(200);
    expect(ok.body.accessToken).toBeDefined();

    const wrongPass = await request(app!.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: `owner-a-${suffix}@mint-test.local`, password: 'WrongPassword123' })
      .expect(401);

    const unknownEmail = await request(app!.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: `nobody-${suffix}@mint-test.local`, password: 'WrongPassword123' })
      .expect(401);

    expect(wrongPass.body.message).toBe('Invalid email or password');
    expect(unknownEmail.body.message).toBe('Invalid email or password');
  });

  it('rotates refresh tokens, detects revoked token reuse, and revokes on logout', async () => {
    const rotated = await request(app!.getHttpServer())
      .post('/api/v1/auth/refresh')
      .set('Cookie', hotelARefreshCookie)
      .send({})
      .expect(200);

    expect(rotated.body.accessToken).toBeDefined();
    const newCookie = rotated.headers['set-cookie'][0];

    // Reusing the old (revoked) refresh cookie must fail and invalidate the token family
    await request(app!.getHttpServer())
      .post('/api/v1/auth/refresh')
      .set('Cookie', hotelARefreshCookie)
      .send({})
      .expect(401);

    // Even the newer token in the compromised family is now revoked
    await request(app!.getHttpServer())
      .post('/api/v1/auth/refresh')
      .set('Cookie', newCookie)
      .send({})
      .expect(401);

    // Fresh login + logout revocation
    const freshLogin = await request(app!.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: `owner-a-${suffix}@mint-test.local`, password: 'StrongPassA#2026' })
      .expect(200);
    const freshCookie = freshLogin.headers['set-cookie'][0];

    await request(app!.getHttpServer())
      .post('/api/v1/auth/logout')
      .set('Cookie', freshCookie)
      .send({})
      .expect(200);

    await request(app!.getHttpServer())
      .post('/api/v1/auth/refresh')
      .set('Cookie', freshCookie)
      .send({})
      .expect(401);
  });

  it('prevents cross-tenant reads, writes, and cross-tenant property assignment', async () => {
    // Hotel A cannot read Hotel B's property
    await request(app!.getHttpServer())
      .get(`/api/v1/properties/${hotelBPropId}`)
      .set('Authorization', `Bearer ${hotelAAccessToken}`)
      .expect(404);

    // Hotel A cannot modify Hotel B's room type
    await request(app!.getHttpServer())
      .patch(`/api/v1/properties/${hotelBPropId}/room-types/${hotelBRoomTypeId}`)
      .set('Authorization', `Bearer ${hotelAAccessToken}`)
      .send({ name: 'Hacked Suite' })
      .expect(404);

    // Hotel A cannot assign Hotel B's propertyId to a new user
    await request(app!.getHttpServer())
      .post('/api/v1/users')
      .set('Authorization', `Bearer ${hotelAAccessToken}`)
      .send({
        email: `cross-${suffix}@mint-test.local`,
        fullName: 'Cross Tenant Attempt',
        password: 'StaffPassword#2026',
        role: 'STAFF',
        propertyIds: [hotelBPropId],
      })
      .expect(400);
  });

  it('enforces RBAC and UserPropertyAccess boundaries within a tenant', async () => {
    // Create a second property in Hotel A
    const prop2 = await request(app!.getHttpServer())
      .post('/api/v1/properties')
      .set('Authorization', `Bearer ${hotelAAccessToken}`)
      .send({
        name: 'Hotel A City Annex',
        propertyType: 'HOTEL',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
        countryCode: 'IN',
        city: 'Mumbai',
      })
      .expect(201);
    hotelAProp2Id = prop2.body.id;

    // Create STAFF user assigned ONLY to Property 1
    await request(app!.getHttpServer())
      .post('/api/v1/users')
      .set('Authorization', `Bearer ${hotelAAccessToken}`)
      .send({
        email: `staff-a-${suffix}@mint-test.local`,
        fullName: 'Staff A',
        password: 'StaffPassword#2026',
        role: 'STAFF',
        propertyIds: [hotelAProp1Id],
      })
      .expect(201);

    const staffLogin = await request(app!.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: `staff-a-${suffix}@mint-test.local`, password: 'StaffPassword#2026' })
      .expect(200);
    hotelAStaffToken = staffLogin.body.accessToken;

    // STAFF can read Property 1
    await request(app!.getHttpServer())
      .get(`/api/v1/properties/${hotelAProp1Id}`)
      .set('Authorization', `Bearer ${hotelAStaffToken}`)
      .expect(200);

    // STAFF cannot read Property 2 (outside UserPropertyAccess)
    await request(app!.getHttpServer())
      .get(`/api/v1/properties/${hotelAProp2Id}`)
      .set('Authorization', `Bearer ${hotelAStaffToken}`)
      .expect(403);

    // STAFF cannot create a property (RBAC denied)
    await request(app!.getHttpServer())
      .post('/api/v1/properties')
      .set('Authorization', `Bearer ${hotelAStaffToken}`)
      .send({
        name: 'Unauthorized Prop',
        propertyType: 'HOTEL',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
        countryCode: 'IN',
        city: 'Delhi',
      })
      .expect(403);
  });

  it('enforces Master Admin separation from hotel tenant endpoints', async () => {
    // Hotel Owner cannot access Master Admin routes
    await request(app!.getHttpServer())
      .get('/api/v1/admin/tenants')
      .set('Authorization', `Bearer ${hotelAAccessToken}`)
      .expect(403);

    // Master Admin can read tenants and platform audit logs
    const tenantsRes = await request(app!.getHttpServer())
      .get('/api/v1/admin/tenants')
      .set('Authorization', `Bearer ${masterAdminToken}`)
      .expect(200);
    expect(Array.isArray(tenantsRes.body)).toBe(true);

    // Master Admin cannot access hotel-tenant-scoped endpoints without tenant context
    await request(app!.getHttpServer())
      .get('/api/v1/properties')
      .set('Authorization', `Bearer ${masterAdminToken}`)
      .expect(403);
  });
});

