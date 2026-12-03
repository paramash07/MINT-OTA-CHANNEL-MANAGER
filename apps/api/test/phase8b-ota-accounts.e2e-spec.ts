process.env.DATABASE_URL =
  process.env.DATABASE_URL ||
  'postgresql://mint_user:mint_dev_password@localhost:5432/mint_ota_db?schema=public';

import { INestApplication, ValidationPipe } from '@nestjs/common';
import { TestingModule, Test } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { GlobalHttpExceptionFilter } from '../src/common/filters/http-exception.filter';
import { PrismaService } from '../src/prisma/prisma.service';

describe('Phase 8B OTA account management (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const suffix = Date.now().toString();
  const tenantIds: string[] = [];
  let tokenA = '';
  let tokenB = '';
  let propertyA = '';
  let propertyB = '';
  let accountId = '';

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
        tenantName: `OTA A ${suffix}`,
        fullName: 'OTA Owner A',
        email: `ota-owner-a-${suffix}@mint-test.local`,
        password: 'StrongPassA#2026',
        propertyName: 'OTA Resort A',
        propertyType: 'HOTEL',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
        countryCode: 'IN',
        city: 'Goa',
      })
      .expect(201);
    tokenA = regA.body.accessToken;
    propertyA = regA.body.user.propertyIds[0];
    tenantIds.push(regA.body.user.tenantId);

    const regB = await request(app.getHttpServer())
      .post('/api/v1/auth/register-hotel')
      .send({
        tenantName: `OTA B ${suffix}`,
        fullName: 'OTA Owner B',
        email: `ota-owner-b-${suffix}@mint-test.local`,
        password: 'StrongPassB#2026',
        propertyName: 'OTA Resort B',
        propertyType: 'HOTEL',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
        countryCode: 'IN',
        city: 'Mumbai',
      })
      .expect(201);
    tokenB = regB.body.accessToken;
    propertyB = regB.body.user.propertyIds[0];
    tenantIds.push(regB.body.user.tenantId);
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

  it('creates, lists, updates credentials and disconnects an OTA account', async () => {
    const created = await request(app.getHttpServer())
      .post(`/api/v1/properties/${propertyA}/ota/accounts`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        providerCode: 'BOOKING_COM',
        externalPropertyId: 'external-property-a',
        externalPropertyName: 'Test property',
        credentials: { apiKey: 'test-api-key', apiSecret: 'test-api-secret' },
      })
      .expect(201);

    accountId = created.body.id;
    expect(created.body.provider.code).toBe('BOOKING_COM');
    expect(created.body.credentialsConfigured).toBe(true);
    expect(created.body).not.toHaveProperty('encryptedCredentials');
    expect(created.body).not.toHaveProperty('credentialNonce');
    expect(created.body).not.toHaveProperty('credentialAuthTag');

    const listed = await request(app.getHttpServer())
      .get(`/api/v1/properties/${propertyA}/ota/accounts`)
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(200);
    expect(listed.body.some((item: { id: string }) => item.id === accountId)).toBe(true);

    await request(app.getHttpServer())
      .put(`/api/v1/properties/${propertyA}/ota/accounts/${accountId}/credentials`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ credentials: { apiKey: 'rotated-test-key', apiSecret: 'rotated-test-secret' } })
      .expect(200);

    await request(app.getHttpServer())
      .post(`/api/v1/properties/${propertyA}/ota/accounts/${accountId}/activate`)
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(201);

    await request(app.getHttpServer())
      .post(`/api/v1/properties/${propertyA}/ota/accounts/${accountId}/disconnect`)
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(201);

    const disconnected = await request(app.getHttpServer())
      .get(`/api/v1/properties/${propertyA}/ota/accounts/${accountId}`)
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(200);
    expect(disconnected.body.status).toBe('DISCONNECTED');
    expect(disconnected.body.credentialsConfigured).toBe(false);
  });

  it('prevents tenant and property cross-account access', async () => {
    await request(app.getHttpServer())
      .get(`/api/v1/properties/${propertyB}/ota/accounts/${accountId}`)
      .set('Authorization', `Bearer ${tokenB}`)
      .expect(404);

    await request(app.getHttpServer())
      .get(`/api/v1/properties/${propertyA}/ota/accounts/${accountId}`)
      .set('Authorization', `Bearer ${tokenB}`)
      .expect(404);
  });
});
