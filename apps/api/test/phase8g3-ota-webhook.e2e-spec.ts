import { requireIsolatedWebhookDatabase } from './isolated-webhook-database';

const isolatedDatabase = requireIsolatedWebhookDatabase(process.env.DATABASE_URL);
process.env.DATABASE_URL = isolatedDatabase.url;

import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';

process.env.OTA_WEBHOOK_PAYLOAD_KEY_VERSION = '1';
process.env.OTA_WEBHOOK_PAYLOAD_KEYS_JSON = JSON.stringify([{ version: 1, key: randomBytes(32).toString('base64') }]);

import { request as httpRequest } from 'node:http';
import { AddressInfo } from 'node:net';
import { INestApplication, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { OtaProviderCode, PrismaClient } from '@prisma/client';
import { UserRole } from '@mint/shared';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { createProductionAdapters } from '../src/ota/adapters/providers';
import { OtaAdapterRegistry } from '../src/ota/adapters/ota-adapter-registry';
import { MockOtaAdapter } from '../src/ota/adapters/testing/mock-ota.adapter';
import { CredentialEncryptionService } from '../src/ota/credential-encryption.service';
import { OtaAccountScope, OtaCredentialAccessService } from '../src/ota/ota-credential-access.service';
import { OtaAccountsService } from '../src/ota/ota-accounts.service';
import { OtaRoomMappingsService } from '../src/ota/ota-room-mappings.service';
import { OtaRatePlanMappingsService } from '../src/ota/ota-rate-plan-mappings.service';
import { OtaMappingResolverService } from '../src/ota/ota-mapping-resolver.service';
import { OtaSyncRecorderService } from '../src/ota/ota-sync-recorder.service';
import {
  OtaWebhookPayloadEncryptionService, WEBHOOK_PAYLOAD_RETENTION_MS,
} from '../src/ota/ota-webhook-payload-encryption.service';
import { OTA_WEBHOOK_MAX_BYTES, registerOtaWebhookIngress } from '../src/ota/ota-webhook-ingress';
import { OTA_WEBHOOK_V2_MAX_SNAPSHOT_BYTES } from '../src/ota/ota-webhook-limits';
import { OtaSyncProcessorService } from '../src/ota/sync/ota-sync-processor.service';
import { OtaSyncRelayService } from '../src/ota/sync/ota-sync-relay.service';
import { LEASE_MS } from '../src/ota/sync/sync-timing';
import { PrismaService } from '../src/prisma/prisma.service';
import { OtaSyncQueue } from '../src/queue/queue.module';
import { otaSyncDeliveryJobId } from '../src/queue/queue.constants';
import { buildQueueConnectionOptions } from '../src/queue/redis-connection';

const SECRET = 'mock-only-signing-secret';
const SIGNATURE = 'x-mock-webhook-signature';
const GUEST = 'hidden-webhook-guest@example.test';
const signature = (body: string) => createHmac('sha256', SECRET).update(body).digest('hex');
const digest = (input: string) => createHash('sha256').update(input).digest('hex');
const route = (accountId: string) => '/api/v1/ota/webhooks/' + accountId;

function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => { release = resolve; });
  return { promise, release };
}

describe('Phase 8G.3 verified OTA webhooks (e2e)', () => {
  let app: INestApplication;
  let productionApp: INestApplication;
  let prisma: PrismaService;
  let encryption: CredentialEncryptionService;
  const tenantIds: string[] = [];
  const mock = new MockOtaAdapter({ capabilities: ['webhookIngest'] });
  const webhook = mock.capabilities.webhookIngest!;
  const registry = new OtaAdapterRegistry(
    [mock, ...createProductionAdapters().filter((adapter) => !adapter.descriptor.providers.includes('BOOKING_COM'))],
    { allowTestOnlyAdapters: true },
  );

  async function start(adapterRegistry?: OtaAdapterRegistry): Promise<INestApplication> {
    const testing = Test.createTestingModule({ imports: [AppModule] });
    if (adapterRegistry) testing.overrideProvider(OtaAdapterRegistry).useValue(adapterRegistry);
    const module = await testing.compile();
    const application = module.createNestApplication();
    application.setGlobalPrefix('api/v1');
    registerOtaWebhookIngress(application);
    await application.listen(0, '127.0.0.1');
    return application;
  }

  async function seed(providerCode: OtaProviderCode = 'BOOKING_COM') {
    const accountId = randomUUID();
    const tenant = await prisma.tenant.create({
      data: { name: 'Webhook test', slug: accountId, contactEmail: 'webhook@example.test', status: 'ACTIVE' },
    });
    tenantIds.push(tenant.id);
    const property = await prisma.property.create({
      data: { tenantId: tenant.id, name: 'Test property', timezone: 'UTC', currency: 'INR', countryCode: 'IN', city: 'Goa' },
    });
    const provider = await prisma.otaProvider.findUniqueOrThrow({ where: { code: providerCode } });
    const envelope = encryption.encryptJson({ mockWebhookSecret: SECRET }, tenant.id, accountId);
    const tenantId = tenant.id;
    const propertyId = property.id;
    await prisma.otaChannelAccount.create({
      data: {
        id: accountId, tenantId, propertyId, providerId: provider.id, status: 'CONNECTED',
        encryptedCredentials: envelope.ciphertext, credentialNonce: envelope.nonce,
        credentialAuthTag: envelope.authTag, credentialKeyVersion: envelope.keyVersion,
      },
    });
    const externalPropertyId = 'property-' + randomUUID();
    const mapping = await prisma.otaPropertyMapping.create({
      data: { tenantId, accountId, propertyId, externalPropertyId, status: 'ACTIVE' },
    });
    return { tenantId, accountId, propertyId, externalPropertyId, mappingId: mapping.id, providerId: provider.id };
  }

  async function seedMappings(account: Awaited<ReturnType<typeof seed>>) {
    const { tenantId, propertyId, accountId } = account;
    const room = await prisma.roomType.create({
      data: { tenantId, propertyId, code: 'WEBHOOK', name: 'Room', totalPhysicalRooms: 3, defaultBaseRate: 100 },
    });
    const ratePlan = await prisma.ratePlan.create({
      data: { tenantId, propertyId, roomTypeId: room.id, code: 'WEBHOOK', name: 'OTA rate' },
    });
    const roomMapping = await prisma.otaRoomMapping.create({
      data: { tenantId, propertyId, accountId, roomTypeId: room.id, externalRoomId: 'synthetic-room', status: 'ACTIVE' },
    });
    const rateMapping = await prisma.otaRatePlanMapping.create({
      data: {
        tenantId, propertyId, accountId, roomTypeId: room.id, ratePlanId: ratePlan.id,
        externalRatePlanId: 'synthetic-rate', status: 'INACTIVE',
      },
    });
    return { room, ratePlan, roomMapping, rateMapping };
  }

  async function ledgerRevision(
    { tenantId, propertyId, accountId }: OtaAccountScope, kind: 'ROOM' | 'RATE_PLAN', externalId: string,
  ) {
    const [row] = await prisma.$queryRaw<{ revision: bigint }[]>`
      SELECT "revision" FROM "ota_inbound_mapping_revisions"
      WHERE "tenantId" = ${tenantId}::uuid AND "propertyId" = ${propertyId}::uuid AND "accountId" = ${accountId}::uuid
        AND "kind" = ${kind} AND "externalId" = ${externalId}
    `;
    return row?.revision ?? 0n;
  }

  async function seedAlternateRoomMapping({ tenantId, propertyId, accountId }: OtaAccountScope) {
    const room = await prisma.roomType.create({
      data: { tenantId, propertyId, code: 'ALTERNATE', name: 'Alternate room', totalPhysicalRooms: 1, defaultBaseRate: 100 },
    });
    return prisma.otaRoomMapping.create({
      data: { tenantId, propertyId, accountId, roomTypeId: room.id, externalRoomId: 'alternate-room', status: 'ACTIVE' },
    });
  }

  async function mappingOwnerToken(tenantId: string) {
    const user = await prisma.user.create({
      data: {
        tenantId, role: 'TENANT_OWNER', email: randomUUID() + '@example.test',
        passwordHash: 'unused-test-password', fullName: 'Mapping fixture owner',
      },
    });
    return app.get(JwtService).sign(
      { sub: user.id, type: 'access', tenantId, role: user.role },
      { secret: app.get(ConfigService).getOrThrow<string>('JWT_ACCESS_SECRET') },
    );
  }

  async function waitForBlockedSession(blockerPid: number, throughPid?: number) {
    for (let poll = 0; poll < 80; poll += 1) {
      const [session] = await prisma.$queryRaw<{ pid: number }[]>`
        WITH RECURSIVE blocked(pid, path) AS (
          SELECT ${blockerPid}::int, ARRAY[${blockerPid}::int]
          UNION ALL
          SELECT s.pid, b.path || s.pid
          FROM blocked b JOIN pg_stat_activity s ON b.pid = ANY(pg_blocking_pids(s.pid))
          WHERE NOT s.pid = ANY(b.path)
        )
        SELECT pid FROM blocked WHERE cardinality(path) > 1
          AND (${throughPid ?? null}::int IS NULL OR ${throughPid ?? null}::int = ANY(path[1:cardinality(path) - 1]))
        ORDER BY cardinality(path), pid LIMIT 1
      `;
      if (session) return session.pid;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`Expected a PostgreSQL session to wait for ${blockerPid}${throughPid ? ` through ${throughPid}` : ''}`);
  }

  let scope: Awaited<ReturnType<typeof seed>>;

  beforeAll(async () => {
    const probe = new PrismaClient({ datasourceUrl: isolatedDatabase.url });
    try {
      const [database] = await probe.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`;
      if (database.name !== isolatedDatabase.databaseName) throw new Error('Webhook E2E database name mismatch');
      console.info(`Webhook E2E isolated database ${database.name}`);
    } finally {
      await probe.$disconnect();
    }
    app = await start(registry);
    prisma = app.get(PrismaService);
    encryption = app.get(CredentialEncryptionService);
    scope = await seed();
  });

  afterEach(() => jest.restoreAllMocks());

  afterAll(async () => {
    if (prisma && tenantIds.length) {
      await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } });
    }
    await productionApp?.close();
    await app?.close();
  });

  function event(fields: Record<string, unknown> = {}) {
    return {
      externalPropertyId: scope.externalPropertyId, externalEventId: randomUUID(), externalReservationId: randomUUID(),
      eventType: 'NEW', checkInDate: '2026-12-20', checkOutDate: '2026-12-22', currency: 'INR',
      priceBasis: 'nightly-total', totalAmount: '0.12',
      rooms: [{ externalRoomId: 'synthetic-room', quantity: 2, adults: 1, children: 0,
        nightlyAmounts: { '2026-12-20': '0.01', '2026-12-21': '0.05' } }],
      ...fields,
    };
  }

  function deliver(body: string, accountId: string = scope.accountId, signed = signature(body), application = app) {
    return request(application.getHttpServer()).post(route(accountId))
      .set('Content-Type', 'application/json').set(SIGNATURE, signed).send(body);
  }

  async function counts(accountId = scope.accountId) {
    const [events, jobs] = await Promise.all([
      prisma.otaWebhookEvent.count({ where: { accountId } }),
      prisma.otaSyncJob.count({ where: { accountId } }),
    ]);
    return { events, jobs };
  }

  function wire(chunks: Buffer[], headers: Record<string, string | string[]>, finish = true) {
    const { port } = app.getHttpServer().address() as AddressInfo;
    return new Promise<{ status: number | undefined; body: unknown }>((resolve, reject) => {
      const send = httpRequest({ host: '127.0.0.1', port, method: 'POST', path: route(scope.accountId), headers }, (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => { body += chunk; });
        res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(body) as unknown }));
        res.on('error', reject);
      });
      send.on('error', reject);
      for (const chunk of chunks) send.write(chunk);
      if (finish) send.end();
    });
  }

  it('signs exact bytes, disposes the handle, and rejects a whitespace-only alteration before parsing', async () => {
    const before = await counts();
    const verify = jest.spyOn(webhook, 'verifyWebhook');
    const parse = jest.spyOn(webhook, 'parseWebhook');
    const body = ' \r\n' + JSON.stringify(event({ guestName: 'Zoë' }), null, 2) + '\n';
    await deliver(body).expect(202, { accepted: true });
    expect(verify.mock.calls[0][0].rawBody.equals(Buffer.from(body))).toBe(true);
    expect(verify.mock.calls[0][1].disposed).toBe(true);
    await deliver(body + ' ', scope.accountId, signature(body)).expect(401, { code: 'OTA_WEBHOOK_UNAUTHORIZED' });
    expect(verify.mock.calls[1][1].disposed).toBe(true);
    expect(parse).toHaveBeenCalledTimes(1);
    expect(await counts()).toEqual({ events: before.events + 1, jobs: before.jobs + 1 });
    expect(await prisma.otaWebhookEvent.count({ where: { accountId: scope.accountId, payloadHash: digest(body) } })).toBe(1);
  });

  it('rejects invalid signatures before parsing, even with JWT authentication headers, and rejects signed malformed JSON', async () => {
    const before = await counts();
    const parse = jest.spyOn(webhook, 'parseWebhook');
    const body = '{broken';
    const user = await prisma.user.create({
      data: {
        tenantId: scope.tenantId, role: 'TENANT_OWNER', email: randomUUID() + '@example.test',
        passwordHash: 'unused-test-password', fullName: 'Webhook fixture owner',
      },
    });
    const token = app.get(JwtService).sign(
      { sub: user.id, type: 'access', tenantId: scope.tenantId, role: user.role },
      { secret: app.get(ConfigService).getOrThrow<string>('JWT_ACCESS_SECRET') },
    );
    await request(app.getHttpServer()).get('/api/v1/auth/me').set('Authorization', 'Bearer ' + token).expect(200);
    await deliver(body, scope.accountId, '0'.repeat(64)).set('Authorization', 'Bearer ' + token)
      .expect(401, { code: 'OTA_WEBHOOK_UNAUTHORIZED' });
    expect(parse).not.toHaveBeenCalled();
    await deliver(body).expect(400, { code: 'OTA_WEBHOOK_INVALID_EVENT' });
    expect(parse).toHaveBeenCalledTimes(1);
    expect(await counts()).toEqual(before);
  });

  it('rejects oversized chunked bodies, unsupported types and encodings, and duplicate signature fields at ingress', async () => {
    const before = await counts();
    const verify = jest.spyOn(webhook, 'verifyWebhook');
    const body = JSON.stringify(event());
    const headers = { 'content-type': 'application/json', [SIGNATURE]: signature(body) };
    expect(await wire([Buffer.alloc(OTA_WEBHOOK_MAX_BYTES), Buffer.from('a')], headers))
      .toEqual({ status: 413, body: { code: 'OTA_WEBHOOK_TOO_LARGE' } });
    expect(await wire([Buffer.from(body)], { ...headers, 'content-type': 'text/plain' }))
      .toEqual({ status: 415, body: { code: 'OTA_WEBHOOK_UNSUPPORTED_MEDIA' } });
    expect(await wire([Buffer.from(body)], { ...headers, 'content-encoding': 'gzip' }))
      .toEqual({ status: 415, body: { code: 'OTA_WEBHOOK_UNSUPPORTED_MEDIA' } });
    expect(await wire([Buffer.from(body)], { ...headers, [SIGNATURE]: [signature(body), signature(body)] }))
      .toEqual({ status: 400, body: { code: 'OTA_WEBHOOK_DUPLICATE_HEADER' } });
    expect(verify).not.toHaveBeenCalled();
    expect(await counts()).toEqual(before);
  });

  it('times out a stalled body without verifying or writing anything', async () => {
    const before = await counts();
    const verify = jest.spyOn(webhook, 'verifyWebhook');
    const body = JSON.stringify(event());
    expect(await wire([Buffer.from(body.slice(0, 1))], {
      'content-type': 'application/json',
      'content-length': String(Buffer.byteLength(body)),
      [SIGNATURE]: signature(body),
    }, false)).toEqual({ status: 408, body: { code: 'OTA_WEBHOOK_BODY_TIMEOUT' } });
    expect(verify).not.toHaveBeenCalled();
    expect(await counts()).toEqual(before);
  });

  it('rejects unknown accounts, a mismatched account provider, and a signed mock provider mismatch', async () => {
    const before = await counts();
    const other = await seed('AGODA');
    const verify = jest.spyOn(webhook, 'verifyWebhook');
    const unknown = randomUUID();
    const body = JSON.stringify(event());
    await deliver(body, unknown).expect(401);
    await deliver(body, other.accountId).expect(401);
    expect(verify).not.toHaveBeenCalled();
    await deliver(JSON.stringify(event({ provider: 'AGODA' }))).expect(400, { code: 'OTA_WEBHOOK_INVALID_EVENT' });
    expect(await counts()).toEqual(before);
    expect(await counts(other.accountId)).toEqual({ events: 0, jobs: 0 });
    expect(await counts(unknown)).toEqual({ events: 0, jobs: 0 });
  });

  it('rejects revoked credentials, disabled accounts, inactive properties and mappings, and suspended tenants', async () => {
    const blocked = await seed();
    const where = { id: blocked.accountId };
    const body = JSON.stringify(event({ externalPropertyId: blocked.externalPropertyId }));
    await prisma.otaChannelAccount.update({ where, data: { credentialsRevokedAt: new Date() } });
    await deliver(body, blocked.accountId).expect(401);
    await prisma.otaChannelAccount.update({ where, data: { credentialsRevokedAt: null, status: 'DISABLED' } });
    await deliver(body, blocked.accountId).expect(401);
    await prisma.otaChannelAccount.update({ where, data: { status: 'CONNECTED' } });
    await prisma.tenant.update({ where: { id: blocked.tenantId }, data: { status: 'SUSPENDED' } });
    await deliver(body, blocked.accountId).expect(401);
    await prisma.tenant.update({ where: { id: blocked.tenantId }, data: { status: 'ACTIVE' } });
    await prisma.property.update({ where: { id: blocked.propertyId }, data: { isActive: false } });
    await deliver(body, blocked.accountId).expect(401);
    await prisma.property.update({ where: { id: blocked.propertyId }, data: { isActive: true } });
    await prisma.otaPropertyMapping.update({ where: { id: blocked.mappingId }, data: { status: 'INACTIVE' } });
    await deliver(body, blocked.accountId).expect(401);
    expect(await counts(blocked.accountId)).toEqual({ events: 0, jobs: 0 });
  });

  it('resolves property identity against the verified account and ignores body-supplied MINT IDs', async () => {
    const other = await seed();
    const before = await counts();
    const injected = { tenantId: other.tenantId, propertyId: other.propertyId, accountId: other.accountId };
    await deliver(JSON.stringify(event({ ...injected, externalPropertyId: other.externalPropertyId }))).expect(401);
    expect(await counts()).toEqual(before);
    const body = JSON.stringify(event(injected));
    await deliver(body).expect(202);
    const stored = await prisma.otaWebhookEvent.findFirstOrThrow({
      where: { tenantId: scope.tenantId, propertyId: scope.propertyId, accountId: scope.accountId, payloadHash: digest(body) },
    });
    expect(await prisma.otaSyncJob.count({ where: { tenantId: scope.tenantId, propertyId: scope.propertyId, entityId: stored.id } })).toBe(1);
    expect(await counts(other.accountId)).toEqual({ events: 0, jobs: 0 });
  });

  it('refuses verification for all six production providers and excludes the mock from production registration', async () => {
    productionApp = await start();
    const prod = productionApp.get(OtaAdapterRegistry);
    const credentials = jest.spyOn(productionApp.get(OtaCredentialAccessService), 'openCredentials');
    expect(prod.list()).toHaveLength(6);
    expect(() => prod.get(mock.descriptor.adapterId)).toThrow();
    expect(() => new OtaAdapterRegistry([mock])).toThrow('TEST_ONLY');
    for (const code of Object.values(OtaProviderCode)) {
      expect(prod.resolve(code).descriptor.integrationStatus).toBe('NOT_IMPLEMENTED');
      const account = await seed(code);
      const body = JSON.stringify(event({ externalPropertyId: account.externalPropertyId }));
      await deliver(body, account.accountId, signature(body), productionApp).expect(401);
      expect(await counts(account.accountId)).toEqual({ events: 0, jobs: 0 });
    }
    expect(credentials).not.toHaveBeenCalled();
  });

  it('commits one event and inbound job for concurrent verified deliveries and rejects event ID reuse', async () => {
    const before = await counts();
    const allVerified = gate();
    const verify = webhook.verifyWebhook.bind(webhook);
    let arrived = 0;
    jest.spyOn(webhook, 'verifyWebhook').mockImplementation(async (...args) => {
      const valid = await verify(...args);
      if (++arrived === 2) allVerified.release();
      await allVerified.promise;
      return valid;
    });
    const body = JSON.stringify(event());
    await Promise.all([deliver(body).expect(202), deliver(body).expect(202)]);
    await deliver(body + '\n').expect(409, { code: 'OTA_WEBHOOK_EVENT_CONFLICT' });
    expect(await counts()).toEqual({ events: before.events + 1, jobs: before.jobs + 1 });
    const stored = await prisma.otaWebhookEvent.findFirstOrThrow({
      where: { accountId: scope.accountId, payloadHash: digest(body) },
    });
    expect(stored).toMatchObject({ signatureValid: true, status: 'QUEUED', eventType: 'RESERVATION_NEW' });
    expect(await prisma.otaWebhookPayload.count({ where: { eventId: stored.id, schemaVersion: 2 } })).toBe(1);
    expect(await prisma.$queryRaw`
      SELECT "inboundReceiptId", "inboundAccountId" FROM "ota_sync_jobs" WHERE "entityId" = ${stored.id}
    `).toEqual([{ inboundReceiptId: stored.id, inboundAccountId: scope.accountId }]);
    expect(await prisma.otaSyncJob.findFirstOrThrow({ where: { entityId: stored.id, accountId: scope.accountId } }))
      .toMatchObject({ direction: 'INBOUND', entityType: 'RESERVATION', status: 'QUEUED', attemptCount: 0, payloadHash: digest(body) });
  });

  it('deduplicates byte-identical deliveries without an event ID using the documented digest fallback', async () => {
    const before = await counts();
    const body = JSON.stringify(event({ externalEventId: undefined }));
    await deliver(body).expect(202);
    await deliver(body).expect(202);
    expect(await counts()).toEqual({ events: before.events + 1, jobs: before.jobs + 1 });
    const stored = await prisma.otaWebhookEvent.findFirstOrThrow({ where: { accountId: scope.accountId, payloadHash: digest(body) } });
    expect(stored.externalEventId).toMatch(/^webhook:body:[a-f0-9]{64}$/);
  });

  it.each(['credentials', 'mapping', 'account'] as const)('rechecks %s changed after verification at the write boundary', async (changed) => {
    const account = await seed();
    const entered = gate();
    const proceed = gate();
    const parse = webhook.parseWebhook.bind(webhook);
    jest.spyOn(webhook, 'parseWebhook').mockImplementationOnce(async (input) => {
      const parsed = await parse(input);
      entered.release();
      await proceed.promise;
      return parsed;
    });
    const body = JSON.stringify(event({ externalPropertyId: account.externalPropertyId }));
    const delivery = deliver(body, account.accountId).then((response) => response);
    try {
      await Promise.race([entered.promise, delivery.then(() => { throw new Error('Delivery did not reach verification'); })]);
      if (changed === 'mapping') {
        await prisma.otaPropertyMapping.update({ where: { id: account.mappingId }, data: { status: 'INACTIVE' } });
      } else if (changed === 'account') {
        await prisma.otaChannelAccount.update({ where: { id: account.accountId }, data: { status: 'DISABLED' } });
      } else {
        const envelope = encryption.encryptJson({ mockWebhookSecret: 'replacement' }, account.tenantId, account.accountId);
        await prisma.otaChannelAccount.update({
          where: { id: account.accountId },
          data: { credentialNonce: envelope.nonce, credentialAuthTag: envelope.authTag, encryptedCredentials: envelope.ciphertext },
        });
      }
    } finally {
      proceed.release();
    }
    expect((await delivery).status).toBe(401);
    expect(await counts(account.accountId)).toEqual({ events: 0, jobs: 0 });
  });

  it.each(['credential revision', 'property mapping', 'room mapping', 'rate mapping', 'room target', 'rate target', 'missing mapping'] as const)(
    'rejects a %s change after authentication even if its fields are restored',
    async (changed) => {
      const account = await seed();
      const mappings = changed === 'missing mapping' ? undefined : await seedMappings(account);
      const entered = gate();
      const proceed = gate();
      const parse = webhook.parseWebhook.bind(webhook);
      jest.spyOn(webhook, 'parseWebhook').mockImplementationOnce(async (input) => {
        const parsed = await parse(input);
        entered.release();
        await proceed.promise;
        return parsed;
      });
      const fields = event({ externalPropertyId: account.externalPropertyId });
      const body = JSON.stringify({
        ...fields, rooms: fields.rooms.map((room) => ({ ...room, externalRatePlanId: 'synthetic-rate' })),
      });
      const pending = deliver(body, account.accountId).then((response) => response);
      try {
        await Promise.race([entered.promise, pending.then(() => { throw new Error('Delivery did not reach verification'); })]);
        switch (changed) {
          case 'credential revision':
            await prisma.otaChannelAccount.update({ where: { id: account.accountId }, data: { credentialsUpdatedAt: new Date() } });
            await prisma.otaChannelAccount.update({ where: { id: account.accountId }, data: { credentialsUpdatedAt: null } });
            break;
          case 'property mapping':
            await prisma.otaPropertyMapping.update({ where: { id: account.mappingId }, data: { status: 'INACTIVE' } });
            await prisma.otaPropertyMapping.update({ where: { id: account.mappingId }, data: { status: 'ACTIVE' } });
            break;
          case 'room mapping':
            await prisma.otaRoomMapping.update({ where: { id: mappings!.roomMapping.id }, data: { status: 'INACTIVE' } });
            await prisma.otaRoomMapping.update({ where: { id: mappings!.roomMapping.id }, data: { status: 'ACTIVE' } });
            break;
          case 'rate mapping':
            await prisma.otaRatePlanMapping.update({ where: { id: mappings!.rateMapping.id }, data: { status: 'ACTIVE' } });
            await prisma.otaRatePlanMapping.update({ where: { id: mappings!.rateMapping.id }, data: { status: 'INACTIVE' } });
            break;
          case 'room target':
            await prisma.roomType.update({ where: { id: mappings!.room.id }, data: { isActive: false } });
            await prisma.roomType.update({ where: { id: mappings!.room.id }, data: { isActive: true } });
            break;
          case 'rate target':
            await prisma.ratePlan.update({ where: { id: mappings!.ratePlan.id }, data: { isActive: false } });
            await prisma.ratePlan.update({ where: { id: mappings!.ratePlan.id }, data: { isActive: true } });
            break;
          case 'missing mapping':
            await seedMappings(account);
            break;
        }
      } finally {
        proceed.release();
      }
      expect((await pending)).toMatchObject({ status: 401, body: { code: 'OTA_WEBHOOK_UNAUTHORIZED' } });
      expect(await counts(account.accountId)).toEqual({ events: 0, jobs: 0 });
      expect(await prisma.otaWebhookPayload.count({ where: { accountId: account.accountId } })).toBe(0);
    },
  );

  it.each([
    'room inserted and deleted', 'rate inserted and deleted', 'room deleted and recreated',
    'room renamed and restored', 'rate renamed and restored', 'mapping moved and restored',
  ] as const)(
    'rejects signed ingress when the catalog changes during authentication (%s)',
    async (scenario) => {
      const account = await seed();
      const fixture = scenario === 'room inserted and deleted' ? undefined : await seedMappings(account);
      let otherAccountId: string | undefined;
      if (scenario === 'mapping moved and restored' && fixture) {
        const provider = await prisma.otaProvider.findUniqueOrThrow({ where: { code: 'EXPEDIA' } });
        const { id } = await prisma.otaChannelAccount.create({
          data: { tenantId: account.tenantId, propertyId: account.propertyId, providerId: provider.id },
        });
        await prisma.$executeRaw`UPDATE "ota_room_mappings" SET "accountId" = ${id}::uuid WHERE id = ${fixture.roomMapping.id}::uuid`;
        otherAccountId = id;
      }
      const raceApp = await start(registry);
      const entered = gate();
      const proceed = gate();
      const parse = webhook.parseWebhook.bind(webhook);
      jest.spyOn(webhook, 'parseWebhook').mockImplementationOnce(async (input) => {
        const parsed = await parse(input);
        entered.release();
        await proceed.promise;
        return parsed;
      });
      const fields = event({ externalPropertyId: account.externalPropertyId });
      const body = JSON.stringify({
        ...fields,
        rooms: fields.rooms.map((entry) => {
          if (scenario === 'rate inserted and deleted') return { ...entry, externalRatePlanId: 'new-rate' };
          if (scenario === 'room renamed and restored') return { ...entry, externalRoomId: 'renamed-room' };
          if (scenario === 'rate renamed and restored') return { ...entry, externalRatePlanId: 'renamed-rate' };
          if (scenario === 'mapping moved and restored') return { ...entry, externalRatePlanId: 'synthetic-rate' };
          return entry;
        }),
      });
      const pending = deliver(body, account.accountId, signature(body), raceApp).then((response) => response);
      try {
        await Promise.race([entered.promise, pending.then(() => { throw new Error('Delivery did not reach verification'); })]);
        if (scenario === 'room inserted and deleted') {
          const { roomMapping } = await seedMappings(account);
          await prisma.$executeRaw`DELETE FROM "ota_room_mappings" WHERE id = ${roomMapping.id}::uuid`;
          expect(await ledgerRevision(account, 'ROOM', 'synthetic-room')).toBe(2n);
          expect(await ledgerRevision(account, 'RATE_PLAN', 'synthetic-rate')).toBe(2n); // FK cascade
        } else if (scenario === 'rate inserted and deleted' && fixture) {
          const ratePlan = await prisma.ratePlan.create({
            data: {
              tenantId: account.tenantId, propertyId: account.propertyId, roomTypeId: fixture.room.id,
              code: 'NEW', name: 'Transient mapped rate',
            },
          });
          const rate = await prisma.otaRatePlanMapping.create({
            data: {
              tenantId: account.tenantId, propertyId: account.propertyId, accountId: account.accountId,
              roomTypeId: fixture.room.id, ratePlanId: ratePlan.id, externalRatePlanId: 'new-rate',
            },
          });
          await prisma.$executeRaw`DELETE FROM "ota_rate_plan_mappings" WHERE id = ${rate.id}::uuid`;
          expect(await ledgerRevision(account, 'RATE_PLAN', 'new-rate')).toBe(2n);
        } else if (scenario === 'room deleted and recreated' && fixture) {
          await prisma.$executeRaw`DELETE FROM "ota_room_mappings" WHERE id = ${fixture.roomMapping.id}::uuid`;
          await prisma.otaRoomMapping.create({ data: fixture.roomMapping });
          expect(await ledgerRevision(account, 'ROOM', 'synthetic-room')).toBe(3n);
        } else if (scenario === 'room renamed and restored' && fixture) {
          await prisma.$executeRaw`UPDATE "ota_room_mappings" SET "externalRoomId" = 'renamed-room' WHERE id = ${fixture.roomMapping.id}::uuid`;
          await prisma.$executeRaw`UPDATE "ota_room_mappings" SET "externalRoomId" = 'synthetic-room' WHERE id = ${fixture.roomMapping.id}::uuid`;
          expect(await ledgerRevision(account, 'ROOM', 'synthetic-room')).toBe(3n);
          expect(await ledgerRevision(account, 'ROOM', 'renamed-room')).toBe(2n);
        } else if (scenario === 'rate renamed and restored' && fixture) {
          await prisma.$executeRaw`UPDATE "ota_rate_plan_mappings" SET "externalRatePlanId" = 'renamed-rate' WHERE id = ${fixture.rateMapping.id}::uuid`;
          await prisma.$executeRaw`UPDATE "ota_rate_plan_mappings" SET "externalRatePlanId" = 'synthetic-rate' WHERE id = ${fixture.rateMapping.id}::uuid`;
          expect(await ledgerRevision(account, 'RATE_PLAN', 'synthetic-rate')).toBe(3n);
          expect(await ledgerRevision(account, 'RATE_PLAN', 'renamed-rate')).toBe(2n);
        } else if (otherAccountId && fixture) {
          await prisma.$executeRaw`UPDATE "ota_room_mappings" SET "accountId" = ${account.accountId}::uuid WHERE id = ${fixture.roomMapping.id}::uuid`;
          await prisma.$executeRaw`UPDATE "ota_room_mappings" SET "accountId" = ${otherAccountId}::uuid WHERE id = ${fixture.roomMapping.id}::uuid`;
          expect(await ledgerRevision(account, 'ROOM', 'synthetic-room')).toBe(4n);
          expect(await ledgerRevision(account, 'RATE_PLAN', 'synthetic-rate')).toBe(4n);
        }
        proceed.release();
        expect(await pending).toMatchObject({ status: 401, body: { code: 'OTA_WEBHOOK_UNAUTHORIZED' } });
        expect(await counts(account.accountId)).toEqual({ events: 0, jobs: 0 });
        expect(await prisma.otaWebhookPayload.count({ where: { accountId: account.accountId } })).toBe(0);
      } finally {
        proceed.release();
        await pending.catch(() => undefined);
        await raceApp.close();
      }
    },
  );

  it('keeps evidence for both sides of direct SQL renames and account moves, including cascaded rate mappings', async () => {
    const owner = await seed();
    const otherTenant = await seed();
    const { room, ratePlan, roomMapping, rateMapping } = await seedMappings(owner);
    await seedMappings(otherTenant);
    const user = await prisma.user.create({
      data: { tenantId: owner.tenantId, email: randomUUID() + '@example.test', fullName: 'Mapping owner',
        role: 'TENANT_OWNER', passwordHash: 'unused-test-password' },
    });
    const tenant = { tenantId: owner.tenantId, userId: user.id, role: UserRole.TENANT_OWNER, propertyIds: [owner.propertyId] };
    await app.get(OtaRoomMappingsService).upsertMapping(
      tenant, owner.propertyId, owner.accountId, room.id, { externalRoomId: 'service-room' },
    );
    await app.get(OtaRatePlanMappingsService).upsertMapping(
      tenant, owner.propertyId, owner.accountId, room.id, ratePlan.id, { externalRatePlanId: 'service-rate' },
    );
    expect(await ledgerRevision(owner, 'ROOM', 'synthetic-room')).toBe(2n);
    expect(await ledgerRevision(owner, 'ROOM', 'service-room')).toBe(1n);
    expect(await ledgerRevision(owner, 'RATE_PLAN', 'synthetic-rate')).toBe(2n);
    expect(await ledgerRevision(owner, 'RATE_PLAN', 'service-rate')).toBe(1n);
    const provider = await prisma.otaProvider.findUniqueOrThrow({ where: { code: 'EXPEDIA' } });
    const { id: accountId } = await prisma.otaChannelAccount.create({
      data: { tenantId: owner.tenantId, propertyId: owner.propertyId, providerId: provider.id },
    });
    const moved = { ...owner, accountId };
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`UPDATE "ota_room_mappings" SET "externalRoomId" = 'renamed-room' WHERE id = ${roomMapping.id}::uuid`;
      await tx.$executeRaw`UPDATE "ota_rate_plan_mappings" SET "externalRatePlanId" = 'renamed-rate' WHERE id = ${rateMapping.id}::uuid`;
    });
    for (const [kind, from, to] of [
      ['ROOM', 'service-room', 'renamed-room'], ['RATE_PLAN', 'service-rate', 'renamed-rate'],
    ] as const) {
      expect(await ledgerRevision(owner, kind, from)).toBe(2n);
      expect(await ledgerRevision(owner, kind, to)).toBe(1n);
      expect(await ledgerRevision(otherTenant, kind, kind === 'ROOM' ? 'synthetic-room' : 'synthetic-rate')).toBe(1n);
      expect(await ledgerRevision(moved, kind, to)).toBe(0n);
    }
    await prisma.$executeRaw`UPDATE "ota_room_mappings" SET "accountId" = ${accountId}::uuid WHERE id = ${roomMapping.id}::uuid`;
    expect(await ledgerRevision(owner, 'ROOM', 'renamed-room')).toBe(2n);
    expect(await ledgerRevision(moved, 'ROOM', 'renamed-room')).toBe(1n);
    expect(await ledgerRevision(owner, 'RATE_PLAN', 'renamed-rate')).toBe(2n);
    expect(await ledgerRevision(moved, 'RATE_PLAN', 'renamed-rate')).toBe(1n);
  });

  it('serializes concurrent ledger increments and rolls back evidence with the mapping write', async () => {
    const owner = await seed();
    const { roomMapping } = await seedMappings(owner);
    const holding = gate();
    const release = gate();
    let blockerPid = 0;
    const first = prisma.$transaction(async (tx) => {
      const [session] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      blockerPid = session.pid;
      await tx.otaRoomMapping.update({ where: { id: roomMapping.id }, data: { status: 'INACTIVE' } });
      holding.release();
      await release.promise;
    });
    const second = holding.promise.then(() => prisma.$transaction(async (tx) => {
      const [session] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      expect(session.pid).not.toBe(blockerPid);
      await tx.otaRoomMapping.update({ where: { id: roomMapping.id }, data: { status: 'INVALID' } });
    }));
    try {
      await Promise.race([holding.promise, first]);
      await waitForBlockedSession(blockerPid);
      expect(await ledgerRevision(owner, 'ROOM', 'synthetic-room')).toBe(1n);
    } finally {
      release.release();
      await Promise.all([first, second]);
    }
    expect(await ledgerRevision(owner, 'ROOM', 'synthetic-room')).toBe(3n);
    await expect(prisma.$transaction(async (tx) => {
      await tx.$executeRaw`UPDATE "ota_room_mappings" SET "externalRoomId" = 'rolled-back' WHERE id = ${roomMapping.id}::uuid`;
      throw new Error('Forced mapping rollback');
    })).rejects.toThrow('Forced mapping rollback');
    expect(await ledgerRevision(owner, 'ROOM', 'rolled-back')).toBe(0n);
    expect(await ledgerRevision(owner, 'ROOM', 'synthetic-room')).toBe(3n);
  });

  it('returns a retryable response when a separate transaction holds a missing identity guard', async () => {
    const owner = await seed();
    const raceApp = await start(registry);
    const holding = gate();
    const release = gate();
    const key = [{
      tenantId: owner.tenantId, propertyId: owner.propertyId, accountId: owner.accountId,
      kind: 'ROOM', externalId: 'synthetic-room',
    }];
    const writer = prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "lock_ota_inbound_mapping_keys"(${JSON.stringify(key)}::jsonb)`;
      holding.release();
      await release.promise;
    });
    const body = JSON.stringify(event({ externalPropertyId: owner.externalPropertyId }));
    try {
      await Promise.race([holding.promise, writer]);
      await deliver(body, owner.accountId, signature(body), raceApp).expect(503, { code: 'OTA_WEBHOOK_RETRY' });
      expect(await counts(owner.accountId)).toEqual({ events: 0, jobs: 0 });
      expect(await prisma.otaWebhookPayload.count({ where: { accountId: owner.accountId } })).toBe(0);
      release.release();
      await writer;
      await deliver(body, owner.accountId, signature(body), raceApp).expect(202);
    } finally {
      release.release();
      await writer;
      await raceApp.close();
    }
  });

  it('does not wait on an unrelated room mapping row in the same account', async () => {
    const owner = await seed();
    const unrelated = await seedMappings(owner);
    const raceApp = await start(registry);
    const holding = gate();
    const release = gate();
    const writer = prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "ota_room_mappings" WHERE id = ${unrelated.roomMapping.id}::uuid FOR UPDATE`;
      holding.release();
      await release.promise;
    });
    const fields = event({ externalPropertyId: owner.externalPropertyId });
    const body = JSON.stringify({ ...fields, rooms: fields.rooms.map((room) => ({ ...room, externalRoomId: 'unrelated-to-held-row' })) });
    try {
      await Promise.race([holding.promise, writer]);
      await deliver(body, owner.accountId, signature(body), raceApp).expect(202);
      expect(await counts(owner.accountId)).toEqual({ events: 1, jobs: 1 });
    } finally {
      release.release();
      await writer;
      await raceApp.close();
    }
  });

  it.each(['property cascade', 'mapping advisory'] as const)(
    'reproduces the original blocking %s lock protocol as a PostgreSQL deadlock',
    async (scenario) => {
      const owner = await seed();
      const { roomMapping } = await seedMappings(owner);
      const alternate = await seedAlternateRoomMapping(owner);
      const writerReady = gate();
      const closeCycle = gate();
      let writerPid = 0;
      const writer = prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;
        const [session] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
        writerPid = session.pid;
        if (scenario === 'property cascade') {
          await tx.$queryRaw`SELECT id FROM "properties" WHERE id = ${owner.propertyId}::uuid FOR UPDATE`;
        } else {
          await tx.$executeRaw`UPDATE "ota_room_mappings" SET "externalRoomId" = 'newly-mapped' WHERE id = ${alternate.id}::uuid`;
        }
        writerReady.release();
        await closeCycle.promise;
        if (scenario === 'property cascade') {
          await tx.$executeRaw`DELETE FROM "properties" WHERE id = ${owner.propertyId}::uuid`;
        } else {
          await tx.$executeRaw`UPDATE "ota_room_mappings" SET "status" = 'INACTIVE' WHERE id = ${roomMapping.id}::uuid`;
        }
      }, { timeout: 7000 });
      const legacyIngress = writerReady.promise.then(() => prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;
        const [session] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
        expect(session.pid).not.toBe(writerPid);
        await tx.$queryRaw`SELECT id FROM "ota_channel_accounts" WHERE id = ${owner.accountId}::uuid FOR UPDATE`;
        if (scenario === 'property cascade') {
          await tx.$queryRaw`SELECT id FROM "properties" WHERE id = ${owner.propertyId}::uuid FOR SHARE`;
        } else {
          await tx.$queryRaw`SELECT id FROM "ota_room_mappings" WHERE id = ${roomMapping.id}::uuid FOR SHARE`;
          const keys = [{ ...owner, kind: 'ROOM', externalId: 'newly-mapped' }];
          await tx.$queryRaw`SELECT 1 FROM "lock_ota_inbound_mapping_keys"(${JSON.stringify(keys)}::jsonb)`;
        }
      }, { timeout: 7000 }));
      const results = Promise.allSettled([writer, legacyIngress]);
      try {
        await Promise.race([writerReady.promise, writer]);
        await waitForBlockedSession(writerPid);
      } finally {
        closeCycle.release();
        await results;
      }
      const outcomes = await results;
      expect(outcomes.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
      expect(outcomes.filter(({ status }) => status === 'rejected')).toEqual([
        { status: 'rejected', reason: expect.objectContaining({ code: 'P2010', meta: expect.objectContaining({ code: '40P01' }) }) },
      ]);
    },
  );

  it.each(['property cascade', 'mapping advisory', 'mapping row'] as const)(
    'returns a retry without waiting under direct SQL contention (%s)',
    async (scenario) => {
      const owner = await seed();
      const { roomMapping } = await seedMappings(owner);
      const alternate = await seedAlternateRoomMapping(owner);
      const raceApp = await start(registry);
      const holding = gate();
      const release = gate();
      let writerPid = 0;
      const writer = prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;
        const [session] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
        writerPid = session.pid;
        if (scenario === 'property cascade') {
          await tx.$queryRaw`SELECT id FROM "properties" WHERE id = ${owner.propertyId}::uuid FOR UPDATE`;
        } else if (scenario === 'mapping advisory') {
          await tx.$executeRaw`UPDATE "ota_room_mappings" SET "externalRoomId" = 'newly-mapped' WHERE id = ${alternate.id}::uuid`;
        } else {
          await tx.$queryRaw`SELECT id FROM "ota_room_mappings" WHERE id = ${roomMapping.id}::uuid FOR UPDATE`;
        }
        holding.release();
        await release.promise;
        if (scenario === 'property cascade') {
          await tx.$executeRaw`DELETE FROM "properties" WHERE id = ${owner.propertyId}::uuid`;
        } else {
          await tx.$executeRaw`UPDATE "ota_room_mappings" SET "status" = 'INACTIVE' WHERE id = ${roomMapping.id}::uuid`;
        }
      }, { timeout: 7000 });
      const fields = event({ externalPropertyId: owner.externalPropertyId });
      const body = JSON.stringify(scenario === 'mapping advisory' ? {
        ...fields, totalAmount: '0.24', rooms: [...fields.rooms, { ...fields.rooms[0], externalRoomId: 'newly-mapped' }],
      } : fields);
      try {
        await Promise.race([holding.promise, writer]);
        await Promise.race([
          deliver(body, owner.accountId, signature(body), raceApp).expect(503, { code: 'OTA_WEBHOOK_RETRY' }),
          waitForBlockedSession(writerPid).then(() => { throw new Error('Ingress entered a PostgreSQL lock wait'); }),
        ]);
        expect(await counts(owner.accountId)).toEqual({ events: 0, jobs: 0 });
        expect(await prisma.otaWebhookPayload.count({ where: { accountId: owner.accountId } })).toBe(0);
        release.release();
        await writer;
        expect(await ledgerRevision(owner, 'ROOM', 'synthetic-room')).toBe(2n);
        if (scenario === 'mapping advisory') {
          expect(await ledgerRevision(owner, 'ROOM', 'newly-mapped')).toBe(1n);
          expect(await ledgerRevision(owner, 'ROOM', 'alternate-room')).toBe(2n);
        }
        await deliver(body, owner.accountId, signature(body), raceApp).expect(scenario === 'property cascade' ? 401 : 202);
      } finally {
        release.release();
        await writer;
        await raceApp.close();
      }
    },
  );

  it('takes the account lock before account settings can lock a mapping while ingress contends', async () => {
    const owner = await seed();
    const user = await prisma.user.create({
      data: {
        tenantId: owner.tenantId, email: randomUUID() + '@example.test', fullName: 'Test owner',
        role: 'TENANT_OWNER', passwordHash: 'unused-test-password',
      },
    });
    const raceApp = await start(registry);
    const holding = gate();
    const release = gate();
    let blockerPid = 0;
    const blocker = prisma.$transaction(async (tx) => {
      const [session] = await tx.$queryRaw<{ pid: number }[]>`
        SELECT pg_backend_pid() AS pid FROM "ota_channel_accounts" WHERE id = ${owner.accountId}::uuid FOR UPDATE
      `;
      blockerPid = session.pid;
      holding.release();
      await release.promise;
    });
    const body = JSON.stringify(event({ externalPropertyId: owner.externalPropertyId }));
    let settings: ReturnType<OtaAccountsService['updateAccount']> | undefined;
    let ingress: Promise<{ status: number }> | undefined;
    try {
      await Promise.race([holding.promise, blocker]);
      settings = app.get(OtaAccountsService).updateAccount({
        tenantId: owner.tenantId, userId: user.id, role: UserRole.TENANT_OWNER, propertyIds: [owner.propertyId],
      }, owner.propertyId, owner.accountId, { externalPropertyName: 'Updated account mapping name' });
      const settingsPid = await Promise.race([
        waitForBlockedSession(blockerPid), settings.then(() => { throw new Error('Settings bypassed the lock'); }),
      ]);
      // The old mapping-first order held this row while blocked on the account.
      expect(await prisma.$queryRaw`
        SELECT id FROM "ota_property_mappings" WHERE id = ${owner.mappingId}::uuid FOR UPDATE NOWAIT
      `).toEqual([{ id: owner.mappingId }]);
      ingress = deliver(body, owner.accountId, signature(body), raceApp).then((response) => response);
      // PostgreSQL queues ingress behind the settings session's tuple lock.
      await Promise.race([
        waitForBlockedSession(blockerPid, settingsPid), ingress.then(() => { throw new Error('Ingress bypassed the lock'); }),
      ]);
      release.release();
      expect(await settings).toMatchObject({ id: owner.accountId });
      expect((await ingress).status).toBe(202);
      expect(await counts(owner.accountId)).toEqual({ events: 1, jobs: 1 });
    } finally {
      release.release();
      await Promise.allSettled([blocker, settings, ingress]);
      await raceApp.close();
    }
  });

  it('commits a mapping API insert and a direct property cascade in PostgreSQL lock order', async () => {
    const owner = await seed();
    const { roomMapping, rateMapping } = await seedMappings(owner);
    await prisma.otaPropertyMapping.delete({ where: { id: owner.mappingId } });
    const token = await mappingOwnerToken(owner.tenantId);
    const path = `/api/v1/properties/${owner.propertyId}/ota/accounts/${owner.accountId}/property-mapping`;
    const putMapping = () => request(app.getHttpServer()).put(path)
      .set('Authorization', 'Bearer ' + token).send({ externalPropertyId: owner.externalPropertyId });
    const holdAdvisory = gate();
    const advisoryHeld = gate();
    const startCascade = gate();
    let advisoryPid = 0;
    let cascadePid = 0;
    const key = `ota-property-mapping:${owner.tenantId}:${owner.providerId}:${owner.externalPropertyId}`;
    const advisory = prisma.$transaction(async (tx) => {
      const [session] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      advisoryPid = session.pid;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`;
      advisoryHeld.release();
      await holdAdvisory.promise;
    }, { timeout: 7000 });
    const mapping = advisoryHeld.promise.then(() => putMapping());
    const cascade = startCascade.promise.then(() => prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;
      const [session] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      cascadePid = session.pid;
      return tx.$executeRaw`DELETE FROM "properties" WHERE id = ${owner.propertyId}::uuid`;
    }, { timeout: 7000 }));
    const results = Promise.allSettled([advisory, mapping, cascade]);
    try {
      await Promise.race([advisoryHeld.promise, advisory]);
      const mappingPid = await Promise.race([
        waitForBlockedSession(advisoryPid), mapping.then(() => { throw new Error('Mapping request did not wait on its advisory guard'); }),
      ]);
      startCascade.release();
      const waitingPid = await Promise.race([
        waitForBlockedSession(advisoryPid, mappingPid), cascade.then(() => { throw new Error('Cascade bypassed the mapping transaction'); }),
      ]);
      expect(waitingPid).toBe(cascadePid);
      expect(await prisma.otaPropertyMapping.count({ where: { accountId: owner.accountId } })).toBe(0);
      expect(await ledgerRevision(owner, 'ROOM', 'synthetic-room')).toBe(1n);
      expect(await ledgerRevision(owner, 'RATE_PLAN', 'synthetic-rate')).toBe(1n);
    } finally {
      // Unblock the writer first and the cascading delete follows it.
      holdAdvisory.release();
      startCascade.release();
      await results;
    }

    const [, mappingResult, cascadeResult] = await results;
    expect(mappingResult).toMatchObject({ status: 'fulfilled', value: { status: 200, body: { accountId: owner.accountId } } });
    expect(cascadeResult).toEqual({ status: 'fulfilled', value: 1 });
    expect(await prisma.property.count({ where: { id: owner.propertyId } })).toBe(0);
    expect(await prisma.otaChannelAccount.count({ where: { id: owner.accountId } })).toBe(0);
    expect(await prisma.otaPropertyMapping.count({ where: { accountId: owner.accountId } })).toBe(0);
    expect(await prisma.otaRoomMapping.count({ where: { id: roomMapping.id } })).toBe(0);
    expect(await prisma.otaRatePlanMapping.count({ where: { id: rateMapping.id } })).toBe(0);
    expect(await ledgerRevision(owner, 'ROOM', 'synthetic-room')).toBe(2n);
    expect(await ledgerRevision(owner, 'RATE_PLAN', 'synthetic-rate')).toBe(2n);
    await putMapping().expect(404);
  });

  it('returns a retryable mapping API response before taking the account lock if the property is locked', async () => {
    const owner = await seed();
    const room = await prisma.roomType.create({
      data: {
        tenantId: owner.tenantId, propertyId: owner.propertyId, code: 'RETRY', name: 'Retry room',
        totalPhysicalRooms: 1, defaultBaseRate: 100,
      },
    });
    const token = await mappingOwnerToken(owner.tenantId);
    const path = `/api/v1/properties/${owner.propertyId}/ota/accounts/${owner.accountId}/room-mappings/${room.id}`;
    const putMapping = () => request(app.getHttpServer()).put(path)
      .set('Authorization', 'Bearer ' + token).send({ externalRoomId: 'retry-room' });
    const holding = gate();
    const release = gate();
    const locker = prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "properties" WHERE id = ${owner.propertyId}::uuid FOR UPDATE`;
      holding.release();
      await release.promise;
    }, { timeout: 7000 });
    try {
      await Promise.race([holding.promise, locker]);
      const unavailable = await putMapping().expect(503);
      expect(unavailable.body).toMatchObject({ error: 'OTA_MAPPING_RETRY' });
      expect(await prisma.$queryRaw`
        SELECT id FROM "ota_channel_accounts" WHERE id = ${owner.accountId}::uuid FOR UPDATE NOWAIT
      `).toEqual([{ id: owner.accountId }]);
      expect(await prisma.otaRoomMapping.count({ where: { accountId: owner.accountId } })).toBe(0);
      expect(await ledgerRevision(owner, 'ROOM', 'retry-room')).toBe(0n);
    } finally {
      release.release();
      await locker;
    }

    const first = await putMapping().expect(200);
    await putMapping().expect(200, first.body);
    expect(await prisma.property.count({ where: { id: owner.propertyId } })).toBe(1);
    expect(await prisma.otaChannelAccount.count({ where: { id: owner.accountId } })).toBe(1);
    expect(await prisma.otaRoomMapping.count({ where: { accountId: owner.accountId } })).toBe(1);
    expect(await ledgerRevision(owner, 'ROOM', 'retry-room')).toBe(1n);
  });

  it('rolls back the event when PostgreSQL rejects the job insert and permits a clean retry', async () => {
    const account = await seed();
    const eventId = randomUUID();
    const body = JSON.stringify(event({ externalPropertyId: account.externalPropertyId, externalEventId: eventId }));
    const storedId = 'webhook:event:' + digest(JSON.stringify([mock.descriptor.adapterId, eventId]));
    const key = 'ota-webhook:' + digest(JSON.stringify([account.accountId, storedId]));
    const blocker = await prisma.otaSyncJob.create({
      data: {
        tenantId: account.tenantId, propertyId: account.propertyId, accountId: account.accountId,
        direction: 'INBOUND', entityType: 'RESERVATION', idempotencyKey: key, payloadHash: '0'.repeat(64),
      },
    });
    await deliver(body, account.accountId).expect(500, { code: 'OTA_WEBHOOK_UNAVAILABLE' });
    expect(await counts(account.accountId)).toEqual({ events: 0, jobs: 1 });
    expect(await prisma.otaWebhookPayload.count({ where: { accountId: account.accountId } })).toBe(0);
    await prisma.otaSyncJob.delete({ where: { id: blocker.id } });
    await deliver(body, account.accountId).expect(202);
    expect(await counts(account.accountId)).toEqual({ events: 1, jobs: 1 });
  });

  it('keeps sensitive webhook data out of persistence, logs, audit metadata and Redis', async () => {
    const account = await seed();
    const rawEventId = 'mock-private-event-identifier';
    const accountData = { externalPropertyId: account.externalPropertyId, externalEventId: rawEventId, guestEmail: GUEST };
    const body = JSON.stringify(event(accountData));
    const logs = ['error', 'warn', 'log', 'debug', 'verbose'].map((level) =>
      jest.spyOn(Logger.prototype, level as 'error').mockImplementation(() => undefined),
    );
    jest.spyOn(webhook, 'parseWebhook').mockRejectedValueOnce(new Error(GUEST));
    await deliver(body, account.accountId).expect(400, { code: 'OTA_WEBHOOK_INVALID_EVENT' });
    await deliver(body, account.accountId).expect(202);

    const events = await prisma.otaWebhookEvent.findMany({ where: { accountId: account.accountId } });
    const jobs = await prisma.otaSyncJob.findMany({ where: { accountId: account.accountId } });
    const audit = await prisma.auditLog.findMany({ where: { tenantId: account.tenantId } });
    expect(events).toHaveLength(1);
    expect(jobs).toHaveLength(1);
    expect(audit).toHaveLength(0);

    const recorder = app.get(OtaSyncRecorderService);
    const config = app.get(ConfigService);
    const queue = new OtaSyncQueue(buildQueueConnectionOptions(config, 'producer'), '8g3-' + randomUUID());
    // Only relay if this account's inbound job is incorrectly included. This test
    // does not relay jobs belonging to other fixtures or existing dev accounts.
    const due = await recorder.listFairDueJobs(new Date(), 1000);
    jest.spyOn(recorder, 'listFairDueJobs').mockResolvedValue(due.filter((job) => job.id === jobs[0].id));
    try {
      const relay = new OtaSyncRelayService(recorder, queue);
      expect(await relay.runRelayTick()).toEqual({ dueCount: 0, enqueuedCount: 0 });
      expect(await queue.queue.getJob(otaSyncDeliveryJobId(jobs[0].id, 1))).toBeUndefined();
      expect(await queue.queue.getJobs()).toEqual([]);
      const envelopes = await prisma.otaWebhookPayload.findMany({ where: { accountId: account.accountId } });
      expect(envelopes).toHaveLength(1);
      const stores = JSON.stringify([events, envelopes, jobs, audit, logs.map((log) => log.mock.calls)]);
      for (const sensitive of [body, GUEST, SECRET, rawEventId, signature(body)]) expect(stores).not.toContain(sensitive);
    } finally {
      await queue.onModuleDestroy();
    }
  });

  it('excludes inbound jobs from outbound claims, processing, completion, cancellation and lease recovery', async () => {
    const account = await seed();
    await deliver(JSON.stringify(event({ externalPropertyId: account.externalPropertyId })), account.accountId).expect(202);
    const recorder = app.get(OtaSyncRecorderService);
    const job = await prisma.otaSyncJob.findFirstOrThrow({ where: { accountId: account.accountId } });
    const processor = new OtaSyncProcessorService(recorder, app.get(OtaMappingResolverService), app.get(OtaCredentialAccessService), registry);
    const now = new Date();
    expect(await recorder.listDueJobs(now, 1000)).not.toContainEqual(expect.objectContaining({ id: job.id }));
    expect(await recorder.listFairDueJobs(now, 1000)).not.toContainEqual(expect.objectContaining({ id: job.id }));
    expect(await recorder.claimJob(job.id, { leaseOwner: 'worker', leaseMs: LEASE_MS }))
      .toEqual({ claimed: false, reason: 'NOT_OUTBOUND' });
    expect(await processor.processSyncJob(job.id, 'worker')).toEqual({ status: 'SKIPPED', reason: 'NOT_OUTBOUND' });
    await expect(recorder.startAttempt(job.tenantId, job.id)).rejects.toMatchObject({ code: 'OTA_SYNC_JOB_NOT_CLAIMABLE' });
    expect(await prisma.otaSyncJob.findUnique({ where: { id: job.id } })).toEqual(job);

    const fence = { leaseOwner: 'worker', attemptCount: 1 };
    const running = await prisma.otaSyncJob.update({
      where: { id: job.id },
      data: { status: 'RUNNING', ...fence, leaseExpiresAt: new Date(now.getTime() - LEASE_MS) },
    });
    await expect(recorder.completeAttempt(job.tenantId, job.id, { kind: 'SUCCEEDED' }, {}, fence))
      .rejects.toMatchObject({ code: 'OTA_SYNC_JOB_NOT_RUNNING' });
    await expect(recorder.cancelAttempt(job.tenantId, job.id, fence, { code: 'TEST', message: 'Test' }))
      .rejects.toMatchObject({ code: 'OTA_SYNC_JOB_NOT_RUNNING' });
    expect(await recorder.listExpiredLeases(now, 1000)).not.toContain(job.id);
    expect(await recorder.recoverExpiredLease(job.id, { now })).toBeNull();
    expect(await prisma.otaSyncJob.findUnique({ where: { id: job.id } })).toEqual(running);
    expect(await prisma.otaSyncHistory.count({ where: { jobId: job.id } })).toBe(0);
  });

  it('uses an allowlisted encrypted snapshot and rejects a cross-scope payload foreign key', async () => {
    const account = await seed();
    const other = await seed();
    const { room, ratePlan, roomMapping, rateMapping } = await seedMappings(account);
    const fields = event({ externalPropertyId: account.externalPropertyId, guestName: GUEST, notes: GUEST });
    const normalizedRooms = fields.rooms.map((entry) => ({ ...entry, externalRatePlanId: 'synthetic-rate' }));
    const rooms = normalizedRooms.map((entry) => ({ ...entry, guestPhone: GUEST, paymentCard: GUEST }));
    const body = JSON.stringify({ ...fields, rooms, ordering: { scheme: 'mock.sequence', value: '42', extra: GUEST } });
    await deliver(body, account.accountId.toUpperCase()).expect(202, { accepted: true });
    const receipt = await prisma.otaWebhookEvent.findFirstOrThrow({ where: { accountId: account.accountId } });
    const envelope = await prisma.otaWebhookPayload.findFirstOrThrow({ where: { eventId: receipt.id } });
    const context = { ...account, eventId: receipt.id, payloadHash: receipt.payloadHash };
    const snapshot = app.get(OtaWebhookPayloadEncryptionService).decrypt(envelope, context);
    const [revisions] = await prisma.$queryRaw<Record<string, string>[]>`
      SELECT a."inboundRevision"::text AS account, t."inboundRevision"::text AS tenant,
        p."inboundRevision"::text AS property, v."inboundRevision"::text AS provider,
        m."inboundRevision"::text AS "propertyMapping", r."inboundRevision"::text AS room,
        rm."inboundRevision"::text AS "roomMapping", rp."inboundRevision"::text AS "ratePlan",
        rmp."inboundRevision"::text AS "rateMapping"
      FROM "ota_channel_accounts" a
      JOIN "tenants" t ON t.id = a."tenantId"
      JOIN "properties" p ON p.id = a."propertyId"
      JOIN "ota_providers" v ON v.id = a."providerId"
      JOIN "ota_property_mappings" m ON m."accountId" = a.id
      JOIN "ota_room_mappings" rm ON rm."accountId" = a.id
      JOIN "room_types" r ON r.id = rm."roomTypeId"
      JOIN "ota_rate_plan_mappings" rmp ON rmp."accountId" = a.id
      JOIN "rate_plans" rp ON rp.id = rmp."ratePlanId"
      WHERE a.id = ${account.accountId}::uuid
    `;
    expect(snapshot).toEqual({
      schemaVersion: 2,
      event: {
        schemaVersion: 1, externalPropertyId: account.externalPropertyId, externalEventId: fields.externalEventId,
        externalReservationId: fields.externalReservationId, eventType: 'NEW',
        ordering: { scheme: 'mock.sequence', value: '42' },
        checkInDate: fields.checkInDate, checkOutDate: fields.checkOutDate, currency: fields.currency,
        totalAmount: fields.totalAmount, rooms: normalizedRooms,
      },
      provenance: {
        accountCredentialRevision: revisions.account,
        tenantRevision: revisions.tenant,
        provider: {
          id: account.providerId, code: 'BOOKING_COM', revision: revisions.provider, isActive: true,
          adapterId: mock.descriptor.adapterId, adapterVersion: mock.descriptor.adapterVersion, integrationStatus: 'TEST_ONLY',
        },
        propertyMapping: {
          id: account.mappingId, revision: revisions.propertyMapping, status: 'ACTIVE',
          externalPropertyId: account.externalPropertyId, propertyId: account.propertyId, propertyRevision: revisions.property,
        },
        rooms: [{
          externalRoomId: 'synthetic-room', identityRevision: '1',
          mapping: {
            id: roomMapping.id, revision: revisions.roomMapping, status: 'ACTIVE',
            roomTypeId: room.id, roomTypeRevision: revisions.room, roomTypeActive: true,
          },
          ratePlan: {
            externalRatePlanId: 'synthetic-rate', identityRevision: '1',
            mapping: {
              id: rateMapping.id, revision: revisions.rateMapping, status: 'INACTIVE',
              roomTypeId: room.id, roomTypeRevision: revisions.room, roomTypeActive: true,
              ratePlanId: ratePlan.id, ratePlanRevision: revisions.ratePlan, ratePlanActive: true, ratePlanRoomTypeId: room.id,
            },
          },
        }],
      },
    });
    expect(envelope.expiresAt.getTime() - receipt.receivedAt.getTime()).toBe(WEBHOOK_PAYLOAD_RETENTION_MS);
    expect(await prisma.otaWebhookPayload.count({ where: { eventId: receipt.id } })).toBe(1);
    await expect(prisma.otaWebhookPayload.create({
      data: { ...envelope, tenantId: other.tenantId, accountId: other.accountId, propertyId: other.propertyId },
    })).rejects.toMatchObject({ code: 'P2003' });
    expect(Buffer.from(envelope.ciphertext).includes(Buffer.from(GUEST))).toBe(false);
  });

  it('persists and decrypts a signed request at the ingress byte limit with complete V2 mapping evidence', async () => {
    const owner = await seed();
    const { room, ratePlan, roomMapping, rateMapping } = await seedMappings(owner);
    const externalRoomId = '\u0800'.repeat(150);
    const externalRatePlanId = '\u0801'.repeat(150);
    await prisma.otaRoomMapping.update({ where: { id: roomMapping.id }, data: { externalRoomId } });
    await prisma.otaRatePlanMapping.update({ where: { id: rateMapping.id }, data: { externalRatePlanId } });
    const nightlyAmounts = Object.fromEntries(Array.from({ length: 200 }, (_, index) => [
      new Date(Date.UTC(2027, 0, index + 1)).toISOString().slice(0, 10), '0.00',
    ]));
    const rooms = Array.from({ length: 50 }, () => ({
      externalRoomId, externalRatePlanId, quantity: 1, adults: 1, children: 0, nightlyAmounts,
    }));
    const fields = event({
      externalPropertyId: owner.externalPropertyId, checkInDate: '2027-01-01', checkOutDate: '2027-07-20',
      totalAmount: '0.00', rooms,
    });
    const unpadded = JSON.stringify({ ...fields, notes: '' });
    const padding = 'x'.repeat(OTA_WEBHOOK_MAX_BYTES - Buffer.byteLength(unpadded));
    const body = JSON.stringify({ ...fields, notes: padding });
    const oversized = JSON.stringify({ ...fields, notes: padding + 'x' });
    expect(Buffer.byteLength(body)).toBe(OTA_WEBHOOK_MAX_BYTES);
    expect(Buffer.byteLength(oversized)).toBe(OTA_WEBHOOK_MAX_BYTES + 1);
    const verify = jest.spyOn(webhook, 'verifyWebhook');

    await deliver(oversized, owner.accountId).expect(413, { code: 'OTA_WEBHOOK_TOO_LARGE' });
    expect(verify).not.toHaveBeenCalled();
    expect(await counts(owner.accountId)).toEqual({ events: 0, jobs: 0 });
    expect(await prisma.otaWebhookPayload.count({ where: { accountId: owner.accountId } })).toBe(0);

    await deliver(body, owner.accountId).expect(202, { accepted: true });
    const receipt = await prisma.otaWebhookEvent.findFirstOrThrow({ where: { accountId: owner.accountId } });
    const envelope = await prisma.otaWebhookPayload.findFirstOrThrow({ where: { eventId: receipt.id } });
    expect(envelope.schemaVersion).toBe(2);
    expect(envelope.ciphertext.length).toBeGreaterThan(OTA_WEBHOOK_MAX_BYTES);
    expect(envelope.ciphertext.length).toBeLessThanOrEqual(OTA_WEBHOOK_V2_MAX_SNAPSHOT_BYTES);
    expect(receipt.payloadHash).toBe(digest(body));
    expect(await counts(owner.accountId)).toEqual({ events: 1, jobs: 1 });
    expect(await prisma.$queryRaw`
      SELECT "direction", "inboundReceiptId", "inboundAccountId" FROM "ota_sync_jobs" WHERE "entityId" = ${receipt.id}
    `).toEqual([{ direction: 'INBOUND', inboundReceiptId: receipt.id, inboundAccountId: owner.accountId }]);
    const snapshot = app.get(OtaWebhookPayloadEncryptionService).decrypt(envelope, {
      ...owner, eventId: receipt.id, payloadHash: receipt.payloadHash,
    });
    if (snapshot.schemaVersion !== 2 || snapshot.event.eventType !== 'NEW') throw new Error('Expected a V2 stay');
    expect(snapshot.event.rooms).toEqual(rooms);
    expect(snapshot.event).not.toHaveProperty('notes');
    expect(snapshot.provenance.rooms).toHaveLength(rooms.length);
    for (const evidence of snapshot.provenance.rooms) {
      expect(evidence).toMatchObject({
        externalRoomId, mapping: { id: roomMapping.id, roomTypeId: room.id },
        ratePlan: { externalRatePlanId, mapping: { id: rateMapping.id, ratePlanId: ratePlan.id } },
      });
    }
  });

  it('enforces the versioned ciphertext byte limits in PostgreSQL', async () => {
    const owner = await seed();
    await deliver(JSON.stringify(event({ externalPropertyId: owner.externalPropertyId })), owner.accountId).expect(202);
    const { eventId } = await prisma.otaWebhookPayload.findFirstOrThrow({ where: { accountId: owner.accountId } });
    const rollback = new Error('Roll back ciphertext size probes');
    for (const [version, limit] of [[1, OTA_WEBHOOK_MAX_BYTES], [2, OTA_WEBHOOK_V2_MAX_SNAPSHOT_BYTES]]) {
      await expect(prisma.$transaction(async (tx) => {
        await tx.$executeRaw`
          UPDATE "ota_webhook_payloads" SET "schemaVersion" = ${version}, "ciphertext" = ${Buffer.alloc(limit)}
          WHERE "eventId" = ${eventId}::uuid
        `;
        throw rollback;
      })).rejects.toBe(rollback);
      await expect(prisma.$executeRaw`
        UPDATE "ota_webhook_payloads" SET "schemaVersion" = ${version}, "ciphertext" = ${Buffer.alloc(limit + 1)}
        WHERE "eventId" = ${eventId}::uuid
      `).rejects.toMatchObject({ code: 'P2010', meta: { code: '23514' } });
    }
  });

  it('accepts a minimal CANCEL without stay data and rejects unsupported price semantics without partial writes', async () => {
    const account = await seed();
    const externalPropertyId = account.externalPropertyId;
    const cancel = {
      externalPropertyId, externalReservationId: randomUUID(), externalEventId: randomUUID(), eventType: 'CANCEL',
      ordering: { scheme: 'mock.sequence', value: '42' }, guestEmail: GUEST,
    };
    await deliver(JSON.stringify(cancel), account.accountId).expect(202);
    const receipt = await prisma.otaWebhookEvent.findFirstOrThrow({ where: { accountId: account.accountId } });
    const envelope = await prisma.otaWebhookPayload.findFirstOrThrow({ where: { eventId: receipt.id } });
    const { externalReservationId, externalEventId, eventType, ordering } = cancel;
    expect(app.get(OtaWebhookPayloadEncryptionService).decrypt(envelope, {
      ...account, eventId: receipt.id, payloadHash: receipt.payloadHash,
    })).toMatchObject({
      schemaVersion: 2,
      event: { externalPropertyId, externalReservationId, externalEventId, eventType, ordering, schemaVersion: 1 },
      provenance: { rooms: [] },
    });

    for (const pricing of [{ currency: 'USD' }, { totalAmount: '0.11' }, { priceBasis: 'tax-exclusive' }, { fees: '0.01' }]) {
      const body = JSON.stringify(event({ externalPropertyId, ...pricing }));
      await deliver(body, account.accountId).expect(422, { code: 'OTA_WEBHOOK_MANUAL_REVIEW' });
    }
    expect(await counts(account.accountId)).toEqual({ events: 1, jobs: 1 });
    expect(await prisma.otaWebhookPayload.count({ where: { accountId: account.accountId } })).toBe(1);
  });

  it('records both missing mappings and an omitted rate plan without inventing provenance', async () => {
    const account = await seed();
    const fields = event({ externalPropertyId: account.externalPropertyId });
    const body = JSON.stringify({
      ...fields,
      totalAmount: '0.24',
      rooms: [fields.rooms[0], { ...fields.rooms[0], externalRoomId: 'unmapped-room', externalRatePlanId: 'unmapped-rate' }],
    });
    await deliver(body, account.accountId).expect(202);
    const receipt = await prisma.otaWebhookEvent.findFirstOrThrow({ where: { accountId: account.accountId } });
    const envelope = await prisma.otaWebhookPayload.findFirstOrThrow({ where: { eventId: receipt.id } });
    const snapshot = app.get(OtaWebhookPayloadEncryptionService).decrypt(envelope, {
      ...account, eventId: receipt.id, payloadHash: receipt.payloadHash,
    });
    expect(snapshot).toMatchObject({
      schemaVersion: 2,
      provenance: {
        rooms: [
          { externalRoomId: 'synthetic-room', identityRevision: '0', mapping: null, ratePlan: null },
          { externalRoomId: 'unmapped-room', identityRevision: '0', mapping: null,
            ratePlan: { externalRatePlanId: 'unmapped-rate', identityRevision: '0', mapping: null } },
        ],
      },
    });
  });

  it('rejects client provenance without persisting a receipt, envelope, or job', async () => {
    const account = await seed();
    const fields = event({ externalPropertyId: account.externalPropertyId });
    for (const body of [
      { ...fields, provenance: { accountCredentialRevision: '7' } },
      { ...fields, rooms: fields.rooms.map((room) => ({ ...room, provenance: { revision: '7' } })) },
    ]) {
      await deliver(JSON.stringify(body), account.accountId).expect(422, { code: 'OTA_WEBHOOK_MANUAL_REVIEW' });
    }
    expect(await counts(account.accountId)).toEqual({ events: 0, jobs: 0 });
    expect(await prisma.otaWebhookPayload.count({ where: { accountId: account.accountId } })).toBe(0);
  });

  it('acknowledges authenticated V1 retries without upgrading the envelope or associating the old job', async () => {
    const account = await seed();
    const eventId = randomUUID();
    const wire = {
      eventType: 'CANCEL', externalEventId: eventId, externalReservationId: randomUUID(),
      externalPropertyId: account.externalPropertyId,
    } as const;
    const expectedEvent = { ...wire, schemaVersion: 1 } as const;
    const body = JSON.stringify(wire);
    const { tenantId, propertyId, accountId } = account;
    const payloadHash = digest(body);
    const externalEventId = 'webhook:event:' + digest(JSON.stringify([mock.descriptor.adapterId, eventId]));
    const receipt = await prisma.otaWebhookEvent.create({
      data: {
        tenantId, propertyId, accountId, externalEventId, payloadHash, eventType: 'RESERVATION_CANCEL',
        status: 'QUEUED', signatureValid: true,
      },
    });
    const encryption = app.get(OtaWebhookPayloadEncryptionService);
    const context = { tenantId, propertyId, accountId, eventId: receipt.id, payloadHash };
    const old = encryption.encrypt(expectedEvent, context, receipt.receivedAt);
    const stored = await prisma.otaWebhookPayload.create({ data: { tenantId, propertyId, accountId, eventId: receipt.id, ...old } });
    const job = await prisma.otaSyncJob.create({
      data: {
        tenantId, propertyId, accountId, direction: 'INBOUND', entityType: 'RESERVATION',
        entityId: receipt.id, idempotencyKey: randomUUID(), payloadHash,
      },
    });

    await deliver(body, accountId).expect(202);
    await deliver(body + '\n', accountId).expect(409, { code: 'OTA_WEBHOOK_EVENT_CONFLICT' });
    expect(await counts(accountId)).toEqual({ events: 1, jobs: 1 });
    expect(await prisma.otaWebhookPayload.findMany({ where: { accountId } })).toEqual([stored]);
    expect(encryption.decrypt(stored, context)).toEqual(expectedEvent);
    expect(await prisma.$queryRaw`SELECT "inboundReceiptId" FROM "ota_sync_jobs" WHERE id = ${job.id}::uuid`)
      .toEqual([{ inboundReceiptId: null }]);
  });

  it('rolls back the receipt when encryption or the database envelope insert fails', async () => {
    const account = await seed();
    const body = JSON.stringify(event({ externalPropertyId: account.externalPropertyId }));
    const service = app.get(OtaWebhookPayloadEncryptionService);
    const encrypt = service.encrypt.bind(service);
    const encryptionSpy = jest.spyOn(service, 'encrypt');
    encryptionSpy.mockImplementationOnce(() => { throw new Error(GUEST); });
    encryptionSpy.mockImplementationOnce((...args) => ({ ...encrypt(...args), nonce: Buffer.alloc(1) }));
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await deliver(body, account.accountId).expect(500, { code: 'OTA_WEBHOOK_UNAVAILABLE' });
      expect(await counts(account.accountId)).toEqual({ events: 0, jobs: 0 });
      expect(await prisma.otaWebhookPayload.count({ where: { accountId: account.accountId } })).toBe(0);
    }
    await deliver(body, account.accountId).expect(202);
    expect(await counts(account.accountId)).toEqual({ events: 1, jobs: 1 });
    expect(await prisma.otaWebhookPayload.count({ where: { accountId: account.accountId } })).toBe(1);
  });

  it('rejects ambiguous pricing before writing any receipt, envelope, or job', async () => {
    const { accountId, externalPropertyId } = await seed();
    const fields = event({ externalPropertyId });
    const valid = JSON.stringify(fields);
    const rejected = [
      valid.replace('"priceBasis":"nightly-total"', '"priceBasis":"tax-exclusive","priceBasis":"nightly-total"'),
      valid.replace('"2026-12-20":"0.01"', '"2026-12-20":"0.03","2026-12-2\\u0030":"0.01"'),
      JSON.stringify({ ...fields, ordering: { scheme: 'sequence', value: '42' } })
        .replace('"value":"42"', '"value":"41","value":"42"'),
      JSON.stringify({ ...fields, taxAmount: GUEST }),
      JSON.stringify({ ...fields, fees: [{ amount: '0.01' }] }),
      JSON.stringify({ ...fields, taxIncluded: true }),
      JSON.stringify({ ...fields, rooms: [{ ...fields.rooms[0], serviceCharge: '0.01' }] }),
      JSON.stringify({ ...fields, priceBasis: 'tax-exclusive' }),
      JSON.stringify({ ...fields, priceBasis: undefined }),
      JSON.stringify({ externalPropertyId, externalEventId: fields.externalEventId,
        externalReservationId: fields.externalReservationId, eventType: 'CANCEL', cancellationFee: '0.01' }),
    ];
    const pricingApp = await start(registry);
    try {
      const deliverPricing = (body: string) => deliver(body, accountId, signature(body), pricingApp);
      for (const body of rejected) {
        await deliverPricing(body).expect(422, { code: 'OTA_WEBHOOK_MANUAL_REVIEW' });
        expect(await counts(accountId)).toEqual({ events: 0, jobs: 0 });
        expect(await prisma.otaWebhookPayload.count({ where: { accountId } })).toBe(0);
      }

      await deliverPricing(valid).expect(202, { accepted: true });
      expect(await counts(accountId)).toEqual({ events: 1, jobs: 1 });
      expect(await prisma.otaWebhookPayload.count({ where: { accountId } })).toBe(1);
    } finally {
      await pricingApp.close();
    }
  });

  it('validates the exact signed room quantity before reconciling or writing prices', async () => {
    const { accountId, externalPropertyId } = await seed();
    const quantityApp = await start(registry);
    const parse = jest.spyOn(JSON, 'parse');
    try {
      const expectNoWrites = async () => {
        expect(await counts(accountId)).toEqual({ events: 0, jobs: 0 });
        expect(await prisma.otaWebhookPayload.count({ where: { accountId } })).toBe(0);
      };
      for (const quantity of ['2e+', '02', '+2', '2,', '2 3']) {
        const body = JSON.stringify(event({ externalPropertyId })).replace('"quantity":2', '"quantity":' + quantity);
        await deliver(body, accountId, signature(body), quantityApp).expect(400, { code: 'OTA_WEBHOOK_INVALID_EVENT' });
        expect(parse.mock.calls.some(([source]) => source === body)).toBe(false);
        await expectNoWrites();
      }

      const rejected = [
        ['2.5', '0.15'],
        ['2.0000000000000001', '0.12'],
        ['1.0000000000000001', '0.06'],
        ['0', '0'],
        ['-2', '0.12'],
        ['101', '6.06'],
        ['2e99999999999999999999', '0.12'],
        ['2e-99999999999999999999', '0'],
        ['"2"', '0.12'],
      ];
      for (const [quantity, totalAmount] of rejected) {
        const body = JSON.stringify(event({ externalPropertyId, totalAmount }))
          .replace('"quantity":2', '"quantity":' + quantity);
        await deliver(body, accountId, signature(body), quantityApp).expect(422, { code: 'OTA_WEBHOOK_MANUAL_REVIEW' });
        expect(parse.mock.calls.some(([source]) => source === body)).toBe(false);
        await expectNoWrites();
      }

      const fields = event({ externalPropertyId, totalAmount: '0.24' });
      const room = JSON.stringify(fields.rooms[0]);
      const fractionalRoom = room.replace('"quantity":2', '"quant\\u0069ty":2.0000000000000001');
      const roundedSecondRoom = JSON.stringify({ ...fields, rooms: [] })
        .replace('"rooms":[]', '"rooms":[' + room + ',' + fractionalRoom + ']');
      await deliver(roundedSecondRoom, accountId, signature(roundedSecondRoom), quantityApp)
        .expect(422, { code: 'OTA_WEBHOOK_MANUAL_REVIEW' });
      expect(parse.mock.calls.some(([source]) => source === roundedSecondRoom)).toBe(false);
      await expectNoWrites();

      const accepted = [['1', '0.06'], ['2', '0.12'], ['2.0', '0.12'], ['20e-1', '0.12'], ['100', '6.00']];
      for (const [quantity, totalAmount] of accepted) {
        const body = JSON.stringify(event({ externalPropertyId, totalAmount }))
          .replace('"quantity":2', '"quantity": ' + quantity);
        await deliver(body, accountId, signature(body), quantityApp).expect(202, { accepted: true });
        expect(parse.mock.calls.some(([source]) => source === body)).toBe(true);
        expect(await prisma.otaWebhookEvent.count({ where: { accountId, payloadHash: digest(body) } })).toBe(1);
      }
      expect(await counts(accountId)).toEqual({ events: accepted.length, jobs: accepted.length });
      expect(await prisma.otaWebhookPayload.count({ where: { accountId } })).toBe(accepted.length);
    } finally {
      parse.mockRestore();
      await quantityApp.close();
    }
  });

  it.each([
    ['ordinary', ''],
    ['trailing whitespace', ' \t'],
    ['embedded control character', '\u0001suffix'],
  ])('preserves Phase 8G.3 receipt deduplication (%s)', async (_label, suffix) => {
    const account = await seed();
    const externalEventId = randomUUID() + suffix;
    const body = JSON.stringify(event({ externalEventId, externalPropertyId: account.externalPropertyId }))
      .replace('"quantity":2', '"quantity":2.0000000000000001')
      .replace('"externalEventId":', '"externalEventId":"superseded","externalEventId":');
    const storedId = 'webhook:event:' + digest(JSON.stringify([mock.descriptor.adapterId, externalEventId]));
    const { tenantId, accountId, propertyId } = account;
    const payloadHash = digest(body);
    const receipt = await prisma.otaWebhookEvent.create({
      data: { tenantId, accountId, propertyId, externalEventId: storedId, eventType: 'RESERVATION_NEW',
        payloadHash, signatureValid: true, status: 'QUEUED' },
    });
    await prisma.otaSyncJob.create({
      data: { tenantId, accountId, propertyId, direction: 'INBOUND', entityType: 'RESERVATION', entityId: receipt.id,
        idempotencyKey: 'ota-webhook:' + digest(JSON.stringify([accountId, storedId])), payloadHash },
    });
    const legacyApp = await start(registry);
    try {
      await deliver(body, accountId, '0'.repeat(64), legacyApp).expect(401, { code: 'OTA_WEBHOOK_UNAUTHORIZED' });
      await deliver(body, accountId, signature(body), legacyApp).expect(202, { accepted: true });
      await deliver(body + '\n', accountId, signature(body + '\n'), legacyApp)
        .expect(409, { code: 'OTA_WEBHOOK_EVENT_CONFLICT' });
      if (suffix) {
        const newBody = JSON.stringify(event({ externalPropertyId: account.externalPropertyId, externalEventId: randomUUID() + suffix }));
        await deliver(newBody, accountId, signature(newBody), legacyApp).expect(400, { code: 'OTA_WEBHOOK_INVALID_EVENT' });
      }
    } finally {
      await legacyApp.close();
    }
    expect(await counts(accountId)).toEqual({ events: 1, jobs: 1 });
    expect(await prisma.otaWebhookEvent.findUnique({ where: { id: receipt.id } })).toEqual(receipt);
    expect(await prisma.otaWebhookPayload.count({ where: { accountId } })).toBe(0);
  });

  it('rate limits a socket address independently of caller-supplied forwarding headers', async () => {
    const before = await counts();
    const limited = await start(registry);
    try {
      const accountId = randomUUID();
      const body = JSON.stringify(event());
      for (let number = 0; number < 60; number += 1) {
        await deliver(body, accountId, signature(body), limited)
          .set('X-Forwarded-For', '192.0.2.' + number).expect(401);
      }
      await deliver(body, accountId, signature(body), limited)
        .set('X-Forwarded-For', '192.0.2.60').expect('Retry-After', /^\d+$/)
        .expect(429, { code: 'OTA_WEBHOOK_RATE_LIMITED' });
      expect(await counts()).toEqual(before);
      expect(await counts(accountId)).toEqual({ events: 0, jobs: 0 });
    } finally {
      await limited.close();
    }
  });
});
