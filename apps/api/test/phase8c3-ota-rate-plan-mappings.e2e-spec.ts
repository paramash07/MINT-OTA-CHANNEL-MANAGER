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
import {
  EXTERNAL_RATE_PLAN_TAKEN_MESSAGE,
  PAIR_TAKEN_MESSAGE,
} from '../src/ota/ota-rate-plan-mappings.service';
import { PrismaService } from '../src/prisma/prisma.service';

describe('Phase 8C.3 OTA rate-plan mappings (e2e)', () => {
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
  // Accounts: A1 Booking.com, A1 Expedia, A1 Agoda (no property mapping), A2, B.
  const acc: Record<string, string> = {};
  // Room types and rate plans by code; A2/B entries belong to the other properties.
  const rt: Record<string, string> = {};
  const rp: Record<string, string> = {};

  const http = () => request(app.getHttpServer());
  const base = (propertyId: string) => `/api/v1/properties/${propertyId}`;
  const rpmUrl = (propertyId: string, accountId: string, roomTypeId: string, ratePlanId: string) =>
    `${base(propertyId)}/ota/accounts/${accountId}/room-mappings/${roomTypeId}/rate-plan-mappings/${ratePlanId}`;
  const roomUrl = (propertyId: string, accountId: string, roomTypeId: string) =>
    `${base(propertyId)}/ota/accounts/${accountId}/room-mappings/${roomTypeId}`;
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

  const put = (
    token: string,
    propertyId: string,
    accountId: string,
    roomTypeId: string,
    ratePlanId: string,
    body: Record<string, unknown>,
  ) => http().put(rpmUrl(propertyId, accountId, roomTypeId, ratePlanId)).set(auth(token)).send(body);
  const status = (
    token: string,
    action: 'activate' | 'deactivate',
    propertyId: string,
    accountId: string,
    roomTypeId: string,
    ratePlanId: string,
  ) => http().post(`${rpmUrl(propertyId, accountId, roomTypeId, ratePlanId)}/${action}`).set(auth(token));
  const get = (token: string, propertyId: string, accountId: string, roomTypeId: string, ratePlanId: string) =>
    http().get(rpmUrl(propertyId, accountId, roomTypeId, ratePlanId)).set(auth(token));
  const roomStatus = (action: 'activate' | 'deactivate', roomTypeId: string) =>
    http().post(`${roomUrl(propertyA1, acc.A1, roomTypeId)}/${action}`).set(auth(tokenA)).expect(201);
  const propertyMappingStatus = (action: 'activate' | 'deactivate') =>
    http()
      .post(`${base(propertyA1)}/ota/accounts/${acc.A1}/property-mapping/${action}`)
      .set(auth(tokenA))
      .expect(201);
  const setRatePlanActive = (code: string, isActive: boolean) =>
    http().patch(`${base(propertyA1)}/rate-plans/${rp[code]}`).set(auth(tokenA)).send({ isActive }).expect(200);
  const setRoomTypeActive = (code: string, isActive: boolean) =>
    http().patch(`${base(propertyA1)}/room-types/${rt[code]}`).set(auth(tokenA)).send({ isActive }).expect(200);

  async function registerTenant(label: string) {
    const res = await http()
      .post('/api/v1/auth/register-hotel')
      .send({
        tenantName: `OTA Rate ${label} ${suffix}`,
        fullName: `Owner ${label}`,
        email: `ota-rate-owner-${label.toLowerCase()}-${suffix}@mint-test.local`,
        password: `StrongPass${label}#2026`,
        propertyName: `Rate Resort ${label}`,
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
    const email = `ota-rate-${role.toLowerCase()}-${suffix}@mint-test.local`;
    const password = `${role}Password#2026`;
    await http()
      .post('/api/v1/users')
      .set(auth(tokenA))
      .send({ email, fullName: `${role} User`, password, role, propertyIds })
      .expect(201);
    const login = await http().post('/api/v1/auth/login').send({ email, password }).expect(200);
    return login.body.accessToken as string;
  }

  async function createRoomType(token: string, propertyId: string, code: string) {
    const res = await http()
      .post(`${base(propertyId)}/room-types`)
      .set(auth(token))
      .send({ code, name: `Room ${code}`, totalPhysicalRooms: 5, defaultBaseRate: 4000 })
      .expect(201);
    return res.body.id as string;
  }

  async function createRatePlan(token: string, propertyId: string, code: string, roomTypeId?: string) {
    const res = await http()
      .post(`${base(propertyId)}/rate-plans`)
      .set(auth(token))
      .send({ code, name: `Plan ${code}`, mealPlan: 'ROOM_ONLY', ...(roomTypeId ? { roomTypeId } : {}) })
      .expect(201);
    return res.body.id as string;
  }

  async function createAccount(token: string, propertyId: string, providerCode: string, externalPropertyId?: string) {
    const res = await http()
      .post(`${base(propertyId)}/ota/accounts`)
      .set(auth(token))
      .send({ providerCode, ...(externalPropertyId ? { externalPropertyId } : {}) })
      .expect(201);
    return res.body.id as string;
  }

  async function mapRoom(token: string, propertyId: string, accountId: string, roomTypeId: string, externalRoomId: string) {
    await http()
      .put(roomUrl(propertyId, accountId, roomTypeId))
      .set(auth(token))
      .send({ externalRoomId })
      .expect(200);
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
      .set(auth(tokenA))
      .send({
        name: 'Rate Second Property',
        propertyType: 'HOTEL',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
        countryCode: 'IN',
        city: 'Pune',
      })
      .expect(201);
    propertyA2 = second.body.id;

    for (const code of ['DLX', 'STD', 'ECO', 'FAM']) {
      rt[code] = await createRoomType(tokenA, propertyA1, code);
    }
    rt.A2 = await createRoomType(tokenA, propertyA2, 'DLX');
    rt.B = await createRoomType(tokenB, propertyB, 'DLX');

    rp.BAR = await createRatePlan(tokenA, propertyA1, 'BAR'); // all room types
    rp.NRF = await createRatePlan(tokenA, propertyA1, 'NRF', rt.DLX); // DLX only
    rp.BB = await createRatePlan(tokenA, propertyA1, 'BB');
    rp.CORP = await createRatePlan(tokenA, propertyA1, 'CORP');
    rp.A2 = await createRatePlan(tokenA, propertyA2, 'BAR');
    rp.B = await createRatePlan(tokenB, propertyB, 'BAR');

    viewerToken = await createUser('VIEWER', [propertyA1]);
    managerToken = await createUser('PROPERTY_MANAGER', [propertyA2]);

    acc.A1 = await createAccount(tokenA, propertyA1, 'BOOKING_COM', `bcom-a1-${suffix}`);
    acc.A1x = await createAccount(tokenA, propertyA1, 'EXPEDIA', `exp-a1-${suffix}`);
    acc.A1g = await createAccount(tokenA, propertyA1, 'AGODA');
    acc.A2 = await createAccount(tokenA, propertyA2, 'BOOKING_COM', `bcom-a2-${suffix}`);
    acc.B = await createAccount(tokenB, propertyB, 'BOOKING_COM', `bcom-b-${suffix}`);

    for (const code of ['DLX', 'STD', 'ECO']) {
      await mapRoom(tokenA, propertyA1, acc.A1, rt[code], `room-${code}-${suffix}`);
    }
    await mapRoom(tokenA, propertyA1, acc.A1x, rt.DLX, `exp-room-dlx-${suffix}`);
    await mapRoom(tokenA, propertyA2, acc.A2, rt.A2, `room-a2-${suffix}`);
    await mapRoom(tokenB, propertyB, acc.B, rt.B, `room-b-${suffix}`);
  });

  afterAll(async () => {
    await prisma.$transaction(async (tx) => {
      await tx.otaChannelAccount.deleteMany({ where: { tenantId: { in: tenantIds } } });
      await tx.tenant.deleteMany({ where: { id: { in: tenantIds } } });
    });
    await app.close();
  });

  it('creates, updates, deactivates and explicitly reactivates a rate-plan mapping', async () => {
    await get(tokenA, propertyA1, acc.A1, rt.DLX, rp.BAR).expect(404);

    const created = await put(tokenA, propertyA1, acc.A1, rt.DLX, rp.BAR, {
      externalRatePlanId: `  rate-bar-${suffix}  `,
      externalRatePlanName: 'Best Available',
    }).expect(200);
    expect(created.body).toMatchObject({
      propertyId: propertyA1,
      accountId: acc.A1,
      provider: { code: 'BOOKING_COM' },
      roomType: { id: rt.DLX, code: 'DLX' },
      ratePlan: { id: rp.BAR, code: 'BAR', roomTypeId: null },
      roomMapping: { externalRoomId: `room-DLX-${suffix}`, status: 'ACTIVE' },
      externalRatePlanId: `rate-bar-${suffix}`,
      externalRatePlanName: 'Best Available',
      status: 'ACTIVE',
      syncReadiness: { ready: false, blockers: ['ACCOUNT_NOT_CONNECTED'] },
    });
    expect(JSON.stringify(created.body)).not.toMatch(/encrypted|credential|nonce|authTag/i);
    const mappingId = created.body.id;

    // Identical PUT: no change and no audit entry.
    await put(tokenA, propertyA1, acc.A1, rt.DLX, rp.BAR, {
      externalRatePlanId: `rate-bar-${suffix}`,
      externalRatePlanName: 'Best Available',
    }).expect(200);
    expect(await prisma.auditLog.count({ where: { resourceId: mappingId } })).toBe(1);

    const updated = await put(tokenA, propertyA1, acc.A1, rt.DLX, rp.BAR, {
      externalRatePlanId: `rate-bar-v2-${suffix}`,
    }).expect(200);
    expect(updated.body.id).toBe(mappingId);
    expect(updated.body.externalRatePlanName).toBeNull();

    const deactivated = await status(tokenA, 'deactivate', propertyA1, acc.A1, rt.DLX, rp.BAR).expect(201);
    expect(deactivated.body.status).toBe('INACTIVE');
    expect(deactivated.body.syncReadiness.blockers).toContain('MAPPING_INACTIVE');

    const editedWhileInactive = await put(tokenA, propertyA1, acc.A1, rt.DLX, rp.BAR, {
      externalRatePlanId: `rate-bar-${suffix}`,
    }).expect(200);
    expect(editedWhileInactive.body.status).toBe('INACTIVE');

    const listed = await http()
      .get(`${base(propertyA1)}/ota/accounts/${acc.A1}/rate-plan-mappings?status=INACTIVE&ratePlanId=${rp.BAR}`)
      .set(auth(tokenA))
      .expect(200);
    expect(listed.body.map((m: { id: string }) => m.id)).toEqual([mappingId]);

    const reactivated = await status(tokenA, 'activate', propertyA1, acc.A1, rt.DLX, rp.BAR).expect(201);
    expect(reactivated.body.status).toBe('ACTIVE');

    expect(await prisma.otaRatePlanMapping.count({ where: { accountId: acc.A1, ratePlanId: rp.BAR } })).toBe(1);
    const audits = await prisma.auditLog.findMany({
      where: { resourceType: 'OtaRatePlanMapping', resourceId: mappingId },
      orderBy: { createdAt: 'asc' },
    });
    expect(audits.map((a) => a.action)).toEqual([
      'OTA_RATE_PLAN_MAPPING_CREATED',
      'OTA_RATE_PLAN_MAPPING_UPDATED',
      'OTA_RATE_PLAN_MAPPING_DEACTIVATED',
      'OTA_RATE_PLAN_MAPPING_UPDATED',
      'OTA_RATE_PLAN_MAPPING_ACTIVATED',
    ]);
    expect(audits.every((a) => a.tenantId === tenantIds[0])).toBe(true);
    expect(JSON.stringify(audits.map((a) => a.metadataJson))).not.toMatch(/encrypted|apiKey|secret/i);
  });

  it('rejects invalid input', async () => {
    for (const body of [
      {},
      { externalRatePlanId: '   ' },
      { externalRatePlanId: 'bad\u0007id' },
      { externalRatePlanId: 'x'.repeat(151) },
      { externalRatePlanId: 'ok', status: 'ACTIVE' },
      { externalRatePlanId: 'ok', externalRatePlanName: 'n'.repeat(256) },
      { externalRatePlanId: 'bad\u0000id' },
      { externalRatePlanId: 'ok', externalRatePlanName: 'bad\u0000name' },
      { externalRatePlanId: 'ok', externalRatePlanName: 'line\nbreak' },
    ]) {
      await put(tokenA, propertyA1, acc.A1, rt.STD, rp.BAR, body).expect(400);
    }
    expect(await prisma.otaRatePlanMapping.count({ where: { accountId: acc.A1, roomTypeId: rt.STD } })).toBe(0);
    for (const query of ['status=DELETED', 'accountId=nope', 'ratePlanId=nope', 'roomTypeId=nope']) {
      await http().get(`${base(propertyA1)}/ota/rate-plan-mappings?${query}`).set(auth(tokenA)).expect(400);
    }
    await get(tokenA, propertyA1, acc.A1, rt.DLX, 'not-a-uuid').expect(400);
  });

  it('stores ordinary Unicode names unchanged', async () => {
    const name = 'Petit-déjeuner inclus · 含早餐 · Завтрак 🌴';
    const created = await put(tokenA, propertyA1, acc.A1x, rt.DLX, rp.CORP, {
      externalRatePlanId: `exp-corp-${suffix}`,
      externalRatePlanName: name,
    }).expect(200);
    expect(created.body.externalRatePlanName).toBe(name);
    const stored = await prisma.otaRatePlanMapping.findUniqueOrThrow({ where: { id: created.body.id } });
    expect(stored.externalRatePlanName).toBe(name);
  });

  it('enforces rate-plan applicability, including rate plans without a room type', async () => {
    // NRF is bound to DLX.
    await put(tokenA, propertyA1, acc.A1, rt.STD, rp.NRF, { externalRatePlanId: `rate-nrf-std-${suffix}` }).expect(400);
    await put(tokenA, propertyA1, acc.A1, rt.DLX, rp.NRF, { externalRatePlanId: `rate-nrf-dlx-${suffix}` }).expect(200);
    // BAR has roomTypeId = null, so it applies to STD as well.
    await put(tokenA, propertyA1, acc.A1, rt.STD, rp.BAR, { externalRatePlanId: `rate-bar-std-${suffix}` }).expect(200);
  });

  it('requires active room type, rate plan, property mapping and room mapping (409)', async () => {
    const attempt = (roomTypeCode: string, ratePlanCode: string, accountId = acc.A1) =>
      put(tokenA, propertyA1, accountId, rt[roomTypeCode], rp[ratePlanCode], {
        externalRatePlanId: `pre-${roomTypeCode}-${ratePlanCode}-${suffix}`,
      });

    // FAM has no room mapping; the Agoda account has no property mapping.
    expect((await attempt('FAM', 'BAR').expect(409)).body.message).toMatch(/room mapping/);
    expect((await attempt('DLX', 'BAR', acc.A1g).expect(409)).body.message).toMatch(/property mapping/);

    await roomStatus('deactivate', rt.ECO);
    expect((await attempt('ECO', 'BAR').expect(409)).body.message).toMatch(/ACTIVE room mapping/);
    await roomStatus('activate', rt.ECO);

    await setRoomTypeActive('ECO', false);
    expect((await attempt('ECO', 'BAR').expect(409)).body.message).toMatch(/Inactive room types/);
    await setRoomTypeActive('ECO', true);

    await setRatePlanActive('BB', false);
    expect((await attempt('ECO', 'BB').expect(409)).body.message).toMatch(/Inactive rate plans/);
    await setRatePlanActive('BB', true);

    await propertyMappingStatus('deactivate');
    expect((await attempt('ECO', 'BAR').expect(409)).body.message).toMatch(/property mapping/);
    await propertyMappingStatus('activate');

    // Reactivation needs the same prerequisites.
    await status(tokenA, 'deactivate', propertyA1, acc.A1, rt.STD, rp.BAR).expect(201);
    await roomStatus('deactivate', rt.STD);
    await status(tokenA, 'activate', propertyA1, acc.A1, rt.STD, rp.BAR).expect(409);
    await roomStatus('activate', rt.STD);
    await status(tokenA, 'activate', propertyA1, acc.A1, rt.STD, rp.BAR).expect(201);
  });

  it('reports accurate syncReadiness blockers without cascading status changes', async () => {
    const readiness = async () => {
      const res = await get(tokenA, propertyA1, acc.A1, rt.STD, rp.BAR).expect(200);
      expect(res.body.status).toBe('ACTIVE');
      return res.body.syncReadiness;
    };

    await http()
      .put(`${base(propertyA1)}/ota/accounts/${acc.A1}/credentials`)
      .set(auth(tokenA))
      .send({ credentials: { apiKey: 'test-only-key' } })
      .expect(200);
    await http().post(`${base(propertyA1)}/ota/accounts/${acc.A1}/activate`).set(auth(tokenA)).expect(201);
    expect(await readiness()).toEqual({ ready: true, blockers: [] });

    await roomStatus('deactivate', rt.STD);
    expect(await readiness()).toEqual({ ready: false, blockers: ['ROOM_MAPPING_INACTIVE'] });
    await roomStatus('activate', rt.STD);

    await setRatePlanActive('BAR', false);
    expect(await readiness()).toEqual({ ready: false, blockers: ['RATE_PLAN_INACTIVE'] });
    await setRatePlanActive('BAR', true);

    await setRoomTypeActive('STD', false);
    expect(await readiness()).toEqual({ ready: false, blockers: ['ROOM_TYPE_INACTIVE'] });
    await setRoomTypeActive('STD', true);

    await propertyMappingStatus('deactivate');
    expect(await readiness()).toEqual({ ready: false, blockers: ['PROPERTY_MAPPING_INACTIVE'] });
    await propertyMappingStatus('activate');

    // No API sets INVALID (reserved for a future sync layer), so set it directly.
    const id = (await get(tokenA, propertyA1, acc.A1, rt.STD, rp.BAR).expect(200)).body.id;
    await prisma.otaRatePlanMapping.update({ where: { id }, data: { status: 'INVALID' } });
    const invalid = await get(tokenA, propertyA1, acc.A1, rt.STD, rp.BAR).expect(200);
    expect(invalid.body.status).toBe('INVALID');
    expect(invalid.body.syncReadiness).toEqual({ ready: false, blockers: ['MAPPING_INVALID'] });
    await prisma.otaRatePlanMapping.update({ where: { id }, data: { status: 'ACTIVE' } });

    await http().post(`${base(propertyA1)}/ota/accounts/${acc.A1}/deactivate`).set(auth(tokenA)).expect(201);
    expect(await readiness()).toEqual({ ready: false, blockers: ['ACCOUNT_NOT_CONNECTED'] });
  });

  it('prevents duplicate external IDs on an account, including inactive holders', async () => {
    const barExternal = `rate-bar-${suffix}`; // held by (DLX, BAR) on account A1
    await put(tokenA, propertyA1, acc.A1, rt.ECO, rp.BAR, { externalRatePlanId: barExternal }).expect(409);

    await status(tokenA, 'deactivate', propertyA1, acc.A1, rt.DLX, rp.BAR).expect(201);
    await put(tokenA, propertyA1, acc.A1, rt.ECO, rp.BAR, { externalRatePlanId: barExternal }).expect(409);
    await status(tokenA, 'activate', propertyA1, acc.A1, rt.DLX, rp.BAR).expect(201);
  });

  it('maps one MINT rate plan on two separate OTA accounts', async () => {
    // Same external ID is allowed on a different account.
    await put(tokenA, propertyA1, acc.A1x, rt.DLX, rp.BAR, { externalRatePlanId: `rate-bar-${suffix}` }).expect(200);

    const byRatePlan = await http()
      .get(`${base(propertyA1)}/ota/rate-plan-mappings?ratePlanId=${rp.BAR}&roomTypeId=${rt.DLX}`)
      .set(auth(tokenA))
      .expect(200);
    expect(byRatePlan.body.map((m: { accountId: string }) => m.accountId).sort()).toEqual(
      [acc.A1, acc.A1x].sort(),
    );
  });

  it('resolves concurrent duplicate creation to one mapping without server errors', async () => {
    const shared = `rate-race-${suffix}`;
    const raced = await Promise.all([
      put(tokenA, propertyA1, acc.A1, rt.ECO, rp.CORP, { externalRatePlanId: shared }),
      put(tokenA, propertyA1, acc.A1, rt.DLX, rp.CORP, { externalRatePlanId: shared }),
    ]);
    expect(raced.map((r) => r.status).sort()).toEqual([200, 409]);
    // Whether the loser hit the in-transaction pre-check or the unique index (P2002),
    // it must get the external-ID conflict message, not a generic or pair message.
    for (const loser of raced.filter((r) => r.status !== 200)) {
      expect(loser.status).toBe(409);
      expect(loser.body.message).toBe(EXTERNAL_RATE_PLAN_TAKEN_MESSAGE);
    }
    expect(await prisma.otaRatePlanMapping.count({ where: { accountId: acc.A1, externalRatePlanId: shared } })).toBe(1);

    const samePair = await Promise.all([
      put(tokenA, propertyA1, acc.A1, rt.STD, rp.CORP, { externalRatePlanId: `rate-corp-1-${suffix}` }),
      put(tokenA, propertyA1, acc.A1, rt.STD, rp.CORP, { externalRatePlanId: `rate-corp-2-${suffix}` }),
    ]);
    // The loser either updates the winner's row (200) or loses the insert race (409).
    expect(samePair.some((r) => r.status === 200)).toBe(true);
    for (const loser of samePair.filter((r) => r.status !== 200)) {
      expect(loser.status).toBe(409);
      expect(loser.body.message).toBe(PAIR_TAKEN_MESSAGE);
    }
    expect(await prisma.otaRatePlanMapping.count({ where: { roomTypeId: rt.STD, ratePlanId: rp.CORP } })).toBe(1);
  });

  it('isolates tenants and rejects property/account/room-type/rate-plan mismatches (404)', async () => {
    await get(tokenB, propertyA1, acc.A1, rt.DLX, rp.BAR).expect(404);
    await http().get(`${base(propertyA1)}/ota/rate-plan-mappings`).set(auth(tokenB)).expect(404);
    await put(tokenB, propertyB, acc.A1, rt.B, rp.B, { externalRatePlanId: 'hijack' }).expect(404);
    await put(tokenB, propertyB, acc.B, rt.B, rp.BAR, { externalRatePlanId: 'hijack' }).expect(404);
    await put(tokenB, propertyB, acc.B, rt.DLX, rp.B, { externalRatePlanId: 'hijack' }).expect(404);

    // Within tenant A: rate plan, room type or account from the other property.
    await put(tokenA, propertyA1, acc.A1, rt.DLX, rp.A2, { externalRatePlanId: 'wrong-plan' }).expect(404);
    await put(tokenA, propertyA1, acc.A1, rt.A2, rp.BAR, { externalRatePlanId: 'wrong-room' }).expect(404);
    await put(tokenA, propertyA2, acc.A1, rt.A2, rp.A2, { externalRatePlanId: 'wrong-account' }).expect(404);

    const listB = await http()
      .get(`${base(propertyB)}/ota/rate-plan-mappings?accountId=${acc.A1}`)
      .set(auth(tokenB))
      .expect(200);
    expect(listB.body).toEqual([]);
  });

  it('enforces database-level integrity even if the API is bypassed', async () => {
    const row = (overrides: Record<string, string>) => ({
      tenantId: tenantIds[0],
      accountId: acc.A1,
      propertyId: propertyA1,
      roomTypeId: rt.DLX,
      ratePlanId: rp.BB,
      externalRatePlanId: `db-bypass-${suffix}`,
      ...overrides,
    });
    // Account of A1 with property A2 (and A2's room type and rate plan).
    await expect(
      prisma.otaRatePlanMapping.create({ data: row({ propertyId: propertyA2, roomTypeId: rt.A2, ratePlanId: rp.A2 }) }),
    ).rejects.toMatchObject({ code: 'P2003' });
    // FAM has no room mapping on account A1.
    await expect(prisma.otaRatePlanMapping.create({ data: row({ roomTypeId: rt.FAM }) })).rejects.toMatchObject({
      code: 'P2003',
    });
    // Tenant B's rate plan under tenant A.
    await expect(prisma.otaRatePlanMapping.create({ data: row({ ratePlanId: rp.B }) })).rejects.toMatchObject({
      code: 'P2003',
    });
    // Duplicate internal mapping (DLX, BAR) on account A1.
    await expect(prisma.otaRatePlanMapping.create({ data: row({ ratePlanId: rp.BAR }) })).rejects.toMatchObject({
      code: 'P2002',
    });
    // Duplicate external ID on account A1. The service picks its 409 message from
    // meta.target, so confirm the real Prisma error names the external ID field.
    const duplicateExternal = await prisma.otaRatePlanMapping
      .create({ data: row({ externalRatePlanId: `rate-bar-${suffix}` }) })
      .catch((error: { code?: string; meta?: { target?: unknown } }) => error);
    expect(duplicateExternal).toMatchObject({ code: 'P2002' });
    expect(JSON.stringify((duplicateExternal as { meta?: { target?: unknown } }).meta?.target)).toContain(
      'externalRatePlanId',
    );
  });

  it('enforces mapping permissions and property assignment', async () => {
    await get(viewerToken, propertyA1, acc.A1, rt.DLX, rp.BAR).expect(200);
    await http().get(`${base(propertyA1)}/ota/rate-plan-mappings`).set(auth(viewerToken)).expect(200);
    await http().get(`${base(propertyA1)}/ota/accounts/${acc.A1}/rate-plan-mappings`).set(auth(viewerToken)).expect(200);
    await put(viewerToken, propertyA1, acc.A1, rt.ECO, rp.BB, { externalRatePlanId: 'viewer' }).expect(403);
    await status(viewerToken, 'activate', propertyA1, acc.A1, rt.DLX, rp.BAR).expect(403);
    await status(viewerToken, 'deactivate', propertyA1, acc.A1, rt.DLX, rp.BAR).expect(403);

    // Property manager is assigned only to property A2.
    await get(managerToken, propertyA1, acc.A1, rt.DLX, rp.BAR).expect(403);
    await put(managerToken, propertyA1, acc.A1, rt.ECO, rp.BB, { externalRatePlanId: 'manager' }).expect(403);
    await put(managerToken, propertyA2, acc.A2, rt.A2, rp.A2, {
      externalRatePlanId: `rate-a2-${suffix}`,
      externalRatePlanName: 'Second',
    }).expect(200);

    await http().get(rpmUrl(propertyA1, acc.A1, rt.DLX, rp.BAR)).expect(401);
  });

  it('does not let OTA account permissions bypass mapping permissions', async () => {
    const original = ROLE_PERMISSIONS[UserRole.PROPERTY_MANAGER];
    const accountUrl = `${base(propertyA2)}/ota/accounts/${acc.A2}`;
    const where = { accountId: acc.A2, roomTypeId: rt.A2, ratePlanId: rp.A2 };
    try {
      ROLE_PERMISSIONS[UserRole.PROPERTY_MANAGER] = original.filter(
        (permission) => permission !== Permission.OTA_MAPPINGS_WRITE,
      );
      const before = await prisma.otaRatePlanMapping.findFirstOrThrow({ where });

      await put(managerToken, propertyA2, acc.A2, rt.A2, rp.A2, { externalRatePlanId: 'bypass' }).expect(403);
      await status(managerToken, 'deactivate', propertyA2, acc.A2, rt.A2, rp.A2).expect(403);
      // The account API has no rate-plan mapping fields; unknown fields are rejected.
      await http()
        .patch(accountUrl)
        .set(auth(managerToken))
        .send({ ratePlanMappings: [{ roomTypeId: rt.A2, ratePlanId: rp.A2, externalRatePlanId: 'bypass' }] })
        .expect(400);
      await http()
        .post(`${base(propertyA2)}/ota/accounts`)
        .set(auth(managerToken))
        .send({ providerCode: 'AGODA', ratePlanMappings: [{ externalRatePlanId: 'bypass' }] })
        .expect(400);

      expect(await prisma.otaRatePlanMapping.findFirstOrThrow({ where })).toEqual(before);
      await get(managerToken, propertyA2, acc.A2, rt.A2, rp.A2).expect(200);

      // Without OTA_MAPPINGS_READ, reads are refused too.
      ROLE_PERMISSIONS[UserRole.PROPERTY_MANAGER] = original.filter(
        (permission) =>
          permission !== Permission.OTA_MAPPINGS_WRITE && permission !== Permission.OTA_MAPPINGS_READ,
      );
      await get(managerToken, propertyA2, acc.A2, rt.A2, rp.A2).expect(403);
      await http().get(`${base(propertyA2)}/ota/rate-plan-mappings`).set(auth(managerToken)).expect(403);
    } finally {
      ROLE_PERMISSIONS[UserRole.PROPERTY_MANAGER] = original;
    }
  });
});
