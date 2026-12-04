process.env.DATABASE_URL =
  process.env.DATABASE_URL ||
  'postgresql://mint_user:mint_dev_password@localhost:5432/mint_ota_db?schema=public';

import { INestApplication, ValidationPipe } from '@nestjs/common';
import { TestingModule, Test } from '@nestjs/testing';
import { Permission, ROLE_PERMISSIONS, UserRole } from '@mint/shared';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { GlobalHttpExceptionFilter } from '../src/common/filters/http-exception.filter';
import { PrismaService } from '../src/prisma/prisma.service';

describe('Phase 8C.2 OTA room mappings (e2e)', () => {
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
  let accountA1Agoda = '';
  let accountA2 = '';
  let accountB = '';
  const rt: Record<string, string> = {};

  const http = () => request(app.getHttpServer());
  const roomUrl = (propertyId: string, accountId: string, roomTypeId: string) =>
    `/api/v1/properties/${propertyId}/ota/accounts/${accountId}/room-mappings/${roomTypeId}`;
  const put = (
    token: string,
    propertyId: string,
    accountId: string,
    roomTypeId: string,
    body: Record<string, unknown>,
  ) =>
    http()
      .put(roomUrl(propertyId, accountId, roomTypeId))
      .set('Authorization', `Bearer ${token}`)
      .send(body);

  async function registerTenant(label: string) {
    const res = await http()
      .post('/api/v1/auth/register-hotel')
      .send({
        tenantName: `OTA Room ${label} ${suffix}`,
        fullName: `Owner ${label}`,
        email: `ota-room-owner-${label.toLowerCase()}-${suffix}@mint-test.local`,
        password: `StrongPass${label}#2026`,
        propertyName: `Room Resort ${label}`,
        propertyType: 'HOTEL',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
        countryCode: 'IN',
        city: 'Goa',
      })
      .expect(201);
    tenantIds.push(res.body.user.tenantId);
    return {
      token: res.body.accessToken as string,
      propertyId: res.body.user.propertyIds[0] as string,
    };
  }

  async function createUser(role: string, propertyIds: string[]) {
    const email = `ota-room-${role.toLowerCase()}-${suffix}@mint-test.local`;
    const password = `${role}Password#2026`;
    await http()
      .post('/api/v1/users')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ email, fullName: `${role} User`, password, role, propertyIds })
      .expect(201);
    const login = await http().post('/api/v1/auth/login').send({ email, password }).expect(200);
    return login.body.accessToken as string;
  }

  async function createRoomType(token: string, propertyId: string, code: string) {
    const res = await http()
      .post(`/api/v1/properties/${propertyId}/room-types`)
      .set('Authorization', `Bearer ${token}`)
      .send({ code, name: `Room ${code}`, totalPhysicalRooms: 5, defaultBaseRate: 4000 })
      .expect(201);
    return res.body.id as string;
  }

  async function createAccount(
    token: string,
    propertyId: string,
    providerCode: string,
    externalPropertyId?: string,
  ) {
    const res = await http()
      .post(`/api/v1/properties/${propertyId}/ota/accounts`)
      .set('Authorization', `Bearer ${token}`)
      .send({ providerCode, ...(externalPropertyId ? { externalPropertyId } : {}) })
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
        name: 'Room Second Property',
        propertyType: 'HOTEL',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
        countryCode: 'IN',
        city: 'Pune',
      })
      .expect(201);
    propertyA2 = second.body.id;

    for (const code of ['DLX', 'STD', 'SUI', 'FAM', 'ECO', 'TWN']) {
      rt[code] = await createRoomType(tokenA, propertyA1, code);
    }
    rt.A2 = await createRoomType(tokenA, propertyA2, 'DLX');
    rt.B = await createRoomType(tokenB, propertyB, 'DLX');

    viewerToken = await createUser('VIEWER', [propertyA1]);
    managerToken = await createUser('PROPERTY_MANAGER', [propertyA2]);

    accountA1 = await createAccount(tokenA, propertyA1, 'BOOKING_COM', `bcom-a1-${suffix}`);
    accountA1Agoda = await createAccount(tokenA, propertyA1, 'AGODA');
    accountA2 = await createAccount(tokenA, propertyA2, 'BOOKING_COM', `bcom-a2-${suffix}`);
    accountB = await createAccount(tokenB, propertyB, 'BOOKING_COM', `bcom-b-${suffix}`);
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

  it('creates, updates, deactivates and explicitly reactivates a room mapping', async () => {
    await http()
      .get(roomUrl(propertyA1, accountA1, rt.DLX))
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(404);

    const created = await put(tokenA, propertyA1, accountA1, rt.DLX, {
      externalRoomId: `  room-dlx-${suffix}  `,
      externalRoomName: 'Deluxe Room',
    }).expect(200);
    expect(created.body).toMatchObject({
      propertyId: propertyA1,
      accountId: accountA1,
      roomType: { id: rt.DLX, code: 'DLX', isActive: true },
      provider: { code: 'BOOKING_COM' },
      externalRoomId: `room-dlx-${suffix}`,
      externalRoomName: 'Deluxe Room',
      status: 'ACTIVE',
    });
    expect(JSON.stringify(created.body)).not.toMatch(/encrypted|credential|nonce|authTag/i);
    const mappingId = created.body.id;

    // Identical PUT is a no-op.
    await put(tokenA, propertyA1, accountA1, rt.DLX, {
      externalRoomId: `room-dlx-${suffix}`,
      externalRoomName: 'Deluxe Room',
    }).expect(200);

    const updated = await put(tokenA, propertyA1, accountA1, rt.DLX, {
      externalRoomId: `room-dlx-v2-${suffix}`,
    }).expect(200);
    expect(updated.body.id).toBe(mappingId);
    expect(updated.body.externalRoomName).toBeNull();

    const deactivated = await http()
      .post(`${roomUrl(propertyA1, accountA1, rt.DLX)}/deactivate`)
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(201);
    expect(deactivated.body.status).toBe('INACTIVE');

    const editedWhileInactive = await put(tokenA, propertyA1, accountA1, rt.DLX, {
      externalRoomId: `room-dlx-${suffix}`,
    }).expect(200);
    expect(editedWhileInactive.body.status).toBe('INACTIVE');

    const listedInactive = await http()
      .get(`/api/v1/properties/${propertyA1}/ota/accounts/${accountA1}/room-mappings?status=INACTIVE`)
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(200);
    expect(listedInactive.body.map((m: { id: string }) => m.id)).toEqual([mappingId]);

    const reactivated = await http()
      .post(`${roomUrl(propertyA1, accountA1, rt.DLX)}/activate`)
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(201);
    expect(reactivated.body.status).toBe('ACTIVE');

    const byProperty = await http()
      .get(
        `/api/v1/properties/${propertyA1}/ota/room-mappings?accountId=${accountA1}&roomTypeId=${rt.DLX}&status=ACTIVE`,
      )
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(200);
    expect(byProperty.body.map((m: { id: string }) => m.id)).toEqual([mappingId]);

    expect(await prisma.otaRoomMapping.count({ where: { roomTypeId: rt.DLX } })).toBe(1);
    const audits = await prisma.auditLog.findMany({
      where: { resourceType: 'OtaRoomMapping', resourceId: mappingId },
      orderBy: { createdAt: 'asc' },
    });
    expect(audits.map((a) => a.action)).toEqual([
      'OTA_ROOM_MAPPING_CREATED',
      'OTA_ROOM_MAPPING_UPDATED',
      'OTA_ROOM_MAPPING_DEACTIVATED',
      'OTA_ROOM_MAPPING_UPDATED',
      'OTA_ROOM_MAPPING_ACTIVATED',
    ]);
    expect(JSON.stringify(audits.map((a) => a.metadataJson))).not.toMatch(
      /encrypted|apiKey|secret/i,
    );
  });

  it('rejects invalid input', async () => {
    for (const body of [
      {},
      { externalRoomId: '   ' },
      { externalRoomId: 'bad\u0007id' },
      { externalRoomId: 'x'.repeat(151) },
      { externalRoomId: 'ok', status: 'ACTIVE' },
      { externalRoomId: 'ok', externalRoomName: 'n'.repeat(256) },
      { externalRoomId: 'bad\u0000id' },
      { externalRoomId: 'ok', externalRoomName: 'bad\u0000name' },
    ]) {
      await put(tokenA, propertyA1, accountA1, rt.STD, body).expect(400);
    }
    await http()
      .get(`/api/v1/properties/${propertyA1}/ota/room-mappings?status=DELETED`)
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(400);
    await http()
      .get(`/api/v1/properties/${propertyA1}/ota/room-mappings?accountId=not-a-uuid`)
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(400);
    await http()
      .get(roomUrl(propertyA1, accountA1, 'not-a-uuid'))
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(400);
  });

  it('requires an active property mapping and an active room type', async () => {
    // AGODA account has no property mapping.
    await put(tokenA, propertyA1, accountA1Agoda, rt.STD, { externalRoomId: 'agoda-std' }).expect(409);

    await http()
      .delete(`/api/v1/properties/${propertyA1}/room-types/${rt.SUI}`)
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(200);
    await put(tokenA, propertyA1, accountA1, rt.SUI, { externalRoomId: `room-sui-${suffix}` }).expect(409);

    // Reactivation is blocked while the account's property mapping is INACTIVE.
    await http()
      .post(`${roomUrl(propertyA1, accountA1, rt.DLX)}/deactivate`)
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(201);
    await http()
      .post(`/api/v1/properties/${propertyA1}/ota/accounts/${accountA1}/property-mapping/deactivate`)
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(201);
    await http()
      .post(`${roomUrl(propertyA1, accountA1, rt.DLX)}/activate`)
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(409);
    await http()
      .post(`/api/v1/properties/${propertyA1}/ota/accounts/${accountA1}/property-mapping/activate`)
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(201);
    await http()
      .post(`${roomUrl(propertyA1, accountA1, rt.DLX)}/activate`)
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(201);
  });

  it('prevents duplicate external room IDs on an account, including inactive holders', async () => {
    const dlxExternal = `room-dlx-${suffix}`;
    await put(tokenA, propertyA1, accountA1, rt.STD, { externalRoomId: dlxExternal }).expect(409);

    await http()
      .post(`${roomUrl(propertyA1, accountA1, rt.DLX)}/deactivate`)
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(201);
    await put(tokenA, propertyA1, accountA1, rt.STD, { externalRoomId: dlxExternal }).expect(409);
    await http()
      .post(`${roomUrl(propertyA1, accountA1, rt.DLX)}/activate`)
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(201);

    // External room IDs are scoped to an account, so another property's account may reuse one.
    await put(tokenA, propertyA2, accountA2, rt.A2, { externalRoomId: dlxExternal }).expect(200);
  });

  it('resolves concurrent duplicate writes to exactly one mapping without server errors', async () => {
    const shared = `room-race-${suffix}`;
    const raced = await Promise.all([
      put(tokenA, propertyA1, accountA1, rt.FAM, { externalRoomId: shared }),
      put(tokenA, propertyA1, accountA1, rt.ECO, { externalRoomId: shared }),
    ]);
    expect(raced.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(
      await prisma.otaRoomMapping.count({ where: { accountId: accountA1, externalRoomId: shared } }),
    ).toBe(1);

    const sameRoomType = await Promise.all([
      put(tokenA, propertyA1, accountA1, rt.TWN, { externalRoomId: `room-twn-1-${suffix}` }),
      put(tokenA, propertyA1, accountA1, rt.TWN, { externalRoomId: `room-twn-2-${suffix}` }),
    ]);
    for (const res of sameRoomType) {
      expect([200, 409]).toContain(res.status);
    }
    expect(sameRoomType.some((r) => r.status === 200)).toBe(true);
    expect(await prisma.otaRoomMapping.count({ where: { roomTypeId: rt.TWN } })).toBe(1);
  });

  it('isolates tenants and rejects property/account/room-type mismatches', async () => {
    await http()
      .get(roomUrl(propertyA1, accountA1, rt.DLX))
      .set('Authorization', `Bearer ${tokenB}`)
      .expect(404);
    await http()
      .get(`/api/v1/properties/${propertyA1}/ota/room-mappings`)
      .set('Authorization', `Bearer ${tokenB}`)
      .expect(404);
    // Tenant B's property with tenant A's account / tenant A's room type.
    await put(tokenB, propertyB, accountA1, rt.B, { externalRoomId: 'hijack' }).expect(404);
    await put(tokenB, propertyB, accountB, rt.DLX, { externalRoomId: 'hijack' }).expect(404);

    // Room type from property A2 through property A1's account.
    await put(tokenA, propertyA1, accountA1, rt.A2, { externalRoomId: 'wrong-room' }).expect(404);
    // Account from property A1 addressed through property A2.
    await put(tokenA, propertyA2, accountA1, rt.A2, { externalRoomId: 'wrong-account' }).expect(404);

    // Tenant-wide list for B never shows A's mappings.
    const listB = await http()
      .get(`/api/v1/properties/${propertyB}/ota/room-mappings?accountId=${accountA1}`)
      .set('Authorization', `Bearer ${tokenB}`)
      .expect(200);
    expect(listB.body).toEqual([]);
  });

  it('enforces database-level tenant/property/account/room-type integrity', async () => {
    const base = {
      tenantId: tenantIds[0],
      externalRoomId: `db-bypass-${suffix}`,
    };
    // Account of property A1 with property A2 and A2's room type.
    await expect(
      prisma.otaRoomMapping.create({
        data: { ...base, accountId: accountA1, propertyId: propertyA2, roomTypeId: rt.A2 },
      }),
    ).rejects.toMatchObject({ code: 'P2003' });
    // Room type of property A2 with property A1's account.
    await expect(
      prisma.otaRoomMapping.create({
        data: { ...base, accountId: accountA1, propertyId: propertyA1, roomTypeId: rt.A2 },
      }),
    ).rejects.toMatchObject({ code: 'P2003' });
    // Tenant B's room type under tenant A.
    await expect(
      prisma.otaRoomMapping.create({
        data: { ...base, accountId: accountA1, propertyId: propertyA1, roomTypeId: rt.B },
      }),
    ).rejects.toMatchObject({ code: 'P2003' });
  });

  it('enforces mapping permissions and property assignment', async () => {
    await http()
      .get(roomUrl(propertyA1, accountA1, rt.DLX))
      .set('Authorization', `Bearer ${viewerToken}`)
      .expect(200);
    await http()
      .get(`/api/v1/properties/${propertyA1}/ota/room-mappings`)
      .set('Authorization', `Bearer ${viewerToken}`)
      .expect(200);
    await put(viewerToken, propertyA1, accountA1, rt.STD, { externalRoomId: 'viewer' }).expect(403);
    for (const action of ['activate', 'deactivate']) {
      await http()
        .post(`${roomUrl(propertyA1, accountA1, rt.DLX)}/${action}`)
        .set('Authorization', `Bearer ${viewerToken}`)
        .expect(403);
    }

    // Property manager is assigned only to property A2.
    await http()
      .get(roomUrl(propertyA1, accountA1, rt.DLX))
      .set('Authorization', `Bearer ${managerToken}`)
      .expect(403);
    await put(managerToken, propertyA1, accountA1, rt.STD, { externalRoomId: 'manager' }).expect(403);
    await put(managerToken, propertyA2, accountA2, rt.A2, {
      externalRoomId: `room-a2-${suffix}`,
      externalRoomName: 'Second',
    }).expect(200);

    await http().get(roomUrl(propertyA1, accountA1, rt.DLX)).expect(401);
  });

  it('does not let OTA_ACCOUNTS_WRITE alone change room mappings', async () => {
    const original = ROLE_PERMISSIONS[UserRole.PROPERTY_MANAGER];
    ROLE_PERMISSIONS[UserRole.PROPERTY_MANAGER] = original.filter(
      (permission) => permission !== Permission.OTA_MAPPINGS_WRITE,
    );
    try {
      const before = await prisma.otaRoomMapping.findFirstOrThrow({
        where: { accountId: accountA2, roomTypeId: rt.A2 },
      });

      await put(managerToken, propertyA2, accountA2, rt.A2, { externalRoomId: 'bypass' }).expect(403);
      await http()
        .post(`${roomUrl(propertyA2, accountA2, rt.A2)}/deactivate`)
        .set('Authorization', `Bearer ${managerToken}`)
        .expect(403);
      // The account API has no room-mapping fields; unknown fields are rejected.
      await http()
        .patch(`/api/v1/properties/${propertyA2}/ota/accounts/${accountA2}`)
        .set('Authorization', `Bearer ${managerToken}`)
        .send({ roomMappings: [{ roomTypeId: rt.A2, externalRoomId: 'bypass' }] })
        .expect(400);

      const after = await prisma.otaRoomMapping.findFirstOrThrow({
        where: { accountId: accountA2, roomTypeId: rt.A2 },
      });
      expect(after).toEqual(before);

      // Reads stay available with OTA_MAPPINGS_READ.
      await http()
        .get(`/api/v1/properties/${propertyA2}/ota/accounts/${accountA2}/room-mappings`)
        .set('Authorization', `Bearer ${managerToken}`)
        .expect(200);
    } finally {
      ROLE_PERMISSIONS[UserRole.PROPERTY_MANAGER] = original;
    }
  });
});
