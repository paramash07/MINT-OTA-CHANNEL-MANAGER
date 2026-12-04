process.env.DATABASE_URL =
  process.env.DATABASE_URL ||
  'postgresql://mint_user:mint_dev_password@localhost:5432/mint_ota_db?schema=public';

import { INestApplication, ValidationPipe } from '@nestjs/common';
import { TestingModule, Test } from '@nestjs/testing';
import { Permission, ROLE_PERMISSIONS, UserRole } from '@mint/shared';
import { Prisma } from '@prisma/client';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { GlobalHttpExceptionFilter } from '../src/common/filters/http-exception.filter';
import { PrismaService } from '../src/prisma/prisma.service';

describe('Phase 8C.1 OTA property mappings (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const suffix = Date.now().toString();
  const tenantIds: string[] = [];
  let tokenA = '';
  let tokenB = '';
  let viewerToken = '';
  let managerToken = '';
  let propertyA1 = '';
  let propertyA2 = '';
  let propertyB = '';
  let accountA1 = '';
  let accountA2 = '';
  let accountB = '';

  const http = () => request(app.getHttpServer());
  const mappingUrl = (propertyId: string, accountId: string) =>
    `/api/v1/properties/${propertyId}/ota/accounts/${accountId}/property-mapping`;

  async function registerTenant(label: string) {
    const res = await http()
      .post('/api/v1/auth/register-hotel')
      .send({
        tenantName: `OTA Map ${label} ${suffix}`,
        fullName: `Owner ${label}`,
        email: `ota-map-owner-${label.toLowerCase()}-${suffix}@mint-test.local`,
        password: `StrongPass${label}#2026`,
        propertyName: `Map Resort ${label}`,
        propertyType: 'HOTEL',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
        countryCode: 'IN',
        city: 'Goa',
      })
      .expect(201);
    tenantIds.push(res.body.user.tenantId);
    return { token: res.body.accessToken as string, propertyId: res.body.user.propertyIds[0] as string };
  }

  async function createUser(role: string, propertyIds: string[]) {
    const email = `ota-map-${role.toLowerCase()}-${suffix}@mint-test.local`;
    const password = `${role}Password#2026`;
    await http()
      .post('/api/v1/users')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ email, fullName: `${role} User`, password, role, propertyIds })
      .expect(201);
    const login = await http().post('/api/v1/auth/login').send({ email, password }).expect(200);
    return login.body.accessToken as string;
  }

  async function createAccount(token: string, propertyId: string) {
    const res = await http()
      .post(`/api/v1/properties/${propertyId}/ota/accounts`)
      .set('Authorization', `Bearer ${token}`)
      .send({ providerCode: 'BOOKING_COM' })
      .expect(201);
    return res.body.id as string;
  }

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

    const tenantA = await registerTenant('A');
    tokenA = tenantA.token;
    propertyA1 = tenantA.propertyId;
    const tenantB = await registerTenant('B');
    tokenB = tenantB.token;
    propertyB = tenantB.propertyId;

    const second = await http()
      .post('/api/v1/properties')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        name: 'Map Second Property',
        propertyType: 'HOTEL',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
        countryCode: 'IN',
        city: 'Pune',
      })
      .expect(201);
    propertyA2 = second.body.id;

    viewerToken = await createUser('VIEWER', [propertyA1]);
    managerToken = await createUser('PROPERTY_MANAGER', [propertyA2]);

    accountA1 = await createAccount(tokenA, propertyA1);
    accountA2 = await createAccount(tokenA, propertyA2);
    accountB = await createAccount(tokenB, propertyB);
  });

  afterAll(async () => {
    await prisma.$transaction(async (tx) => {
      await tx.otaChannelAccount.deleteMany({
        where: { tenantId: { in: tenantIds } },
      });
      await tx.tenant.deleteMany({ where: { id: { in: tenantIds } } });
    });
    await app.close();
  });

  it('creates, updates, deactivates and reactivates a mapping with audit history', async () => {
    await http().get(mappingUrl(propertyA1, accountA1)).set('Authorization', `Bearer ${tokenA}`).expect(404);

    const created = await http()
      .put(mappingUrl(propertyA1, accountA1))
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ externalPropertyId: `  bcom-a1-${suffix}  `, externalPropertyName: 'Resort A1' })
      .expect(200);
    expect(created.body).toMatchObject({
      propertyId: propertyA1,
      accountId: accountA1,
      externalPropertyId: `bcom-a1-${suffix}`,
      externalPropertyName: 'Resort A1',
      status: 'ACTIVE',
      provider: { code: 'BOOKING_COM' },
    });
    const mappingId = created.body.id;

    const updated = await http()
      .put(mappingUrl(propertyA1, accountA1))
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ externalPropertyId: `bcom-a1v2-${suffix}` })
      .expect(200);
    expect(updated.body.id).toBe(mappingId);
    expect(updated.body.externalPropertyName).toBeNull();

    const deactivated = await http()
      .post(`${mappingUrl(propertyA1, accountA1)}/deactivate`)
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(201);
    expect(deactivated.body.status).toBe('INACTIVE');

    const listedInactive = await http()
      .get(`/api/v1/properties/${propertyA1}/ota/property-mappings?status=INACTIVE`)
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(200);
    expect(listedInactive.body.map((m: { id: string }) => m.id)).toEqual([mappingId]);

    const editedWhileInactive = await http()
      .put(mappingUrl(propertyA1, accountA1))
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ externalPropertyId: `bcom-a1-${suffix}` })
      .expect(200);
    expect(editedWhileInactive.body.status).toBe('INACTIVE');

    const reactivated = await http()
      .post(`${mappingUrl(propertyA1, accountA1)}/activate`)
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(201);
    expect(reactivated.body.status).toBe('ACTIVE');

    expect(
      await prisma.otaPropertyMapping.count({ where: { accountId: accountA1 } }),
    ).toBe(1);

    const audits = await prisma.auditLog.findMany({
      where: { resourceType: 'OtaPropertyMapping', resourceId: mappingId },
      orderBy: { createdAt: 'asc' },
    });
    expect(audits.map((a) => a.action)).toEqual([
      'OTA_PROPERTY_MAPPING_CREATED',
      'OTA_PROPERTY_MAPPING_UPDATED',
      'OTA_PROPERTY_MAPPING_DEACTIVATED',
      'OTA_PROPERTY_MAPPING_UPDATED',
      'OTA_PROPERTY_MAPPING_ACTIVATED',
    ]);
    expect(audits.every((a) => a.tenantId === tenantIds[0])).toBe(true);
  });

  it('rejects invalid input', async () => {
    for (const body of [
      {},
      { externalPropertyId: '   ' },
      { externalPropertyId: 'bad\u0007id' },
      { externalPropertyId: 'x'.repeat(151) },
      { externalPropertyId: 'ok', status: 'ACTIVE' },
      { externalPropertyId: 'bad\u0000id' },
      { externalPropertyId: 'ok', externalPropertyName: 'bad\u0000name' },
    ]) {
      await http()
        .put(mappingUrl(propertyA1, accountA1))
        .set('Authorization', `Bearer ${tokenA}`)
        .send(body)
        .expect(400);
    }
    // The OTA account endpoints share the same name rule.
    await http()
      .patch(`/api/v1/properties/${propertyA1}/ota/accounts/${accountA1}`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ externalPropertyName: 'bad\u0000name' })
      .expect(400);
    await http()
      .post(`/api/v1/properties/${propertyA1}/ota/accounts`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ providerCode: 'AGODA', externalPropertyId: 'nul-test', externalPropertyName: 'bad\u0000name' })
      .expect(400);
    await http()
      .get(`/api/v1/properties/${propertyA1}/ota/property-mappings?status=DELETED`)
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(400);
    await http()
      .get(mappingUrl(propertyA1, 'not-a-uuid'))
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(400);
  });

  it('prevents one external property from being active on two properties of a tenant', async () => {
    const shared = `bcom-shared-${suffix}`;
    await http()
      .put(mappingUrl(propertyA1, accountA1))
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ externalPropertyId: shared })
      .expect(200);

    await http()
      .put(mappingUrl(propertyA2, accountA2))
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ externalPropertyId: shared })
      .expect(409);

    await http()
      .post(`${mappingUrl(propertyA1, accountA1)}/deactivate`)
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(201);
    await http()
      .put(mappingUrl(propertyA2, accountA2))
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ externalPropertyId: shared })
      .expect(200);

    await http()
      .post(`${mappingUrl(propertyA1, accountA1)}/activate`)
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(409);
  });

  it('isolates tenants and binds accounts to their own property', async () => {
    await http().get(mappingUrl(propertyA1, accountA1)).set('Authorization', `Bearer ${tokenB}`).expect(404);
    await http()
      .put(mappingUrl(propertyB, accountA1))
      .set('Authorization', `Bearer ${tokenB}`)
      .send({ externalPropertyId: 'hijack' })
      .expect(404);
    await http()
      .get(`/api/v1/properties/${propertyA1}/ota/property-mappings`)
      .set('Authorization', `Bearer ${tokenB}`)
      .expect(404);

    // Account A1 belongs to property A1, so it cannot be addressed through property A2.
    await http()
      .put(mappingUrl(propertyA2, accountA1))
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ externalPropertyId: 'wrong-property' })
      .expect(404);

    // Duplicate prevention is tenant-scoped; it must not reveal other tenants' mappings.
    await http()
      .put(mappingUrl(propertyB, accountB))
      .set('Authorization', `Bearer ${tokenB}`)
      .send({ externalPropertyId: `bcom-shared-${suffix}` })
      .expect(200);
  });

  it('enforces the database account-property binding even if the API is bypassed', async () => {
    await expect(
      prisma.otaPropertyMapping.create({
        data: {
          tenantId: tenantIds[0],
          accountId: accountA1,
          propertyId: propertyA2,
          externalPropertyId: `db-bypass-${suffix}`,
        },
      }),
    ).rejects.toMatchObject({ code: 'P2003' } satisfies Partial<Prisma.PrismaClientKnownRequestError>);
  });

  it('enforces mapping permissions and property assignment', async () => {
    await http().get(mappingUrl(propertyA1, accountA1)).set('Authorization', `Bearer ${viewerToken}`).expect(200);
    await http()
      .get(`/api/v1/properties/${propertyA1}/ota/property-mappings`)
      .set('Authorization', `Bearer ${viewerToken}`)
      .expect(200);
    await http()
      .put(mappingUrl(propertyA1, accountA1))
      .set('Authorization', `Bearer ${viewerToken}`)
      .send({ externalPropertyId: 'viewer-write' })
      .expect(403);
    await http()
      .post(`${mappingUrl(propertyA1, accountA1)}/deactivate`)
      .set('Authorization', `Bearer ${viewerToken}`)
      .expect(403);

    // Property manager is assigned only to property A2.
    await http().get(mappingUrl(propertyA1, accountA1)).set('Authorization', `Bearer ${managerToken}`).expect(403);
    await http()
      .put(mappingUrl(propertyA1, accountA1))
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ externalPropertyId: 'manager-write' })
      .expect(403);
    await http()
      .put(mappingUrl(propertyA2, accountA2))
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ externalPropertyId: `bcom-a2-${suffix}`, externalPropertyName: 'Second' })
      .expect(200);

    await http().get(mappingUrl(propertyA1, accountA1)).expect(401);
  });

  it('does not let OTA_ACCOUNTS_WRITE alone change mappings through the account API', async () => {
    const original = ROLE_PERMISSIONS[UserRole.PROPERTY_MANAGER];
    ROLE_PERMISSIONS[UserRole.PROPERTY_MANAGER] = original.filter(
      (permission) => permission !== Permission.OTA_MAPPINGS_WRITE,
    );
    try {
      const where = {
        tenantId_accountId_propertyId: {
          tenantId: tenantIds[0],
          accountId: accountA2,
          propertyId: propertyA2,
        },
      };
      const before = await prisma.otaPropertyMapping.findUniqueOrThrow({ where });
      const accountUrl = `/api/v1/properties/${propertyA2}/ota/accounts/${accountA2}`;

      for (const body of [
        { externalPropertyId: 'bypass-id' },
        { externalPropertyName: 'bypass-name' },
      ]) {
        await http().patch(accountUrl).set('Authorization', `Bearer ${managerToken}`).send(body).expect(403);
      }
      await http()
        .post(`/api/v1/properties/${propertyA2}/ota/accounts`)
        .set('Authorization', `Bearer ${managerToken}`)
        .send({ providerCode: 'AGODA', externalPropertyId: 'bypass-create' })
        .expect(403);
      await http()
        .put(mappingUrl(propertyA2, accountA2))
        .set('Authorization', `Bearer ${managerToken}`)
        .send({ externalPropertyId: 'bypass-put' })
        .expect(403);
      await http()
        .post(`${mappingUrl(propertyA2, accountA2)}/deactivate`)
        .set('Authorization', `Bearer ${managerToken}`)
        .expect(403);

      const after = await prisma.otaPropertyMapping.findUniqueOrThrow({ where });
      expect(after).toEqual(before);
      expect(
        await prisma.otaChannelAccount.count({
          where: { propertyId: propertyA2, provider: { code: 'AGODA' } },
        }),
      ).toBe(0);

      // Account-only operations remain available with OTA_ACCOUNTS_WRITE.
      await http().patch(accountUrl).set('Authorization', `Bearer ${managerToken}`).send({}).expect(200);
    } finally {
      ROLE_PERMISSIONS[UserRole.PROPERTY_MANAGER] = original;
    }
  });

  it('applies mapping rules to mapping changes made through the account API', async () => {
    const accountA1Url = `/api/v1/properties/${propertyA1}/ota/accounts/${accountA1}`;
    const mappingA1 = await prisma.otaPropertyMapping.findFirstOrThrow({
      where: { accountId: accountA1 },
    });
    expect(mappingA1.status).toBe('INACTIVE');

    // PATCH changes the identity but never silently reactivates.
    const patched = await http()
      .patch(accountA1Url)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ externalPropertyId: `bcom-a1-patched-${suffix}` })
      .expect(200);
    expect(patched.body.propertyMappings).toEqual([
      expect.objectContaining({
        externalPropertyId: `bcom-a1-patched-${suffix}`,
        status: 'INACTIVE',
      }),
    ]);

    // Name-only PATCH keeps the external ID; it fails if no mapping exists yet.
    const renamed = await http()
      .patch(accountA1Url)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ externalPropertyName: 'Renamed A1' })
      .expect(200);
    expect(renamed.body.propertyMappings[0]).toMatchObject({
      externalPropertyId: `bcom-a1-patched-${suffix}`,
      externalPropertyName: 'Renamed A1',
      status: 'INACTIVE',
    });

    await http()
      .post(`${mappingUrl(propertyA1, accountA1)}/activate`)
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(201);

    // Duplicate active external IDs are rejected through PATCH too.
    await http()
      .patch(`/api/v1/properties/${propertyA2}/ota/accounts/${accountA2}`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ externalPropertyId: `bcom-a1-patched-${suffix}` })
      .expect(409);

    await http()
      .patch(accountA1Url)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ externalPropertyId: '   ' })
      .expect(400);

    // Account creation with a duplicate mapping is rejected and rolled back.
    const agodaA1 = await http()
      .post(`/api/v1/properties/${propertyA1}/ota/accounts`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ providerCode: 'AGODA', externalPropertyId: `agoda-${suffix}` })
      .expect(201);
    await http()
      .post(`/api/v1/properties/${propertyA2}/ota/accounts`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ providerCode: 'AGODA', externalPropertyId: `agoda-${suffix}` })
      .expect(409);
    expect(
      await prisma.otaChannelAccount.count({
        where: { propertyId: propertyA2, provider: { code: 'AGODA' } },
      }),
    ).toBe(0);
    await http()
      .post(`/api/v1/properties/${propertyA2}/ota/accounts`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ providerCode: 'AGODA', externalPropertyName: 'Name only' })
      .expect(400);

    const mappingA1Audits = await prisma.auditLog.findMany({
      where: { resourceType: 'OtaPropertyMapping', resourceId: mappingA1.id },
      orderBy: { createdAt: 'asc' },
    });
    expect(mappingA1Audits.map((a) => a.action).slice(-3)).toEqual([
      'OTA_PROPERTY_MAPPING_UPDATED',
      'OTA_PROPERTY_MAPPING_UPDATED',
      'OTA_PROPERTY_MAPPING_ACTIVATED',
    ]);
    const agodaMapping = await prisma.otaPropertyMapping.findFirstOrThrow({
      where: { accountId: agodaA1.body.id },
    });
    expect(
      await prisma.auditLog.count({
        where: { resourceId: agodaMapping.id, action: 'OTA_PROPERTY_MAPPING_CREATED' },
      }),
    ).toBe(1);
  });
});
