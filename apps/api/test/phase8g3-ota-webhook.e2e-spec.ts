process.env.DATABASE_URL =
  process.env.DATABASE_URL ||
  'postgresql://mint_user:mint_dev_password@localhost:5432/mint_ota_db?schema=public';

import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';

process.env.OTA_WEBHOOK_PAYLOAD_KEY_VERSION = '1';
process.env.OTA_WEBHOOK_PAYLOAD_KEYS_JSON = JSON.stringify([{ version: 1, key: randomBytes(32).toString('base64') }]);

import { request as httpRequest } from 'node:http';
import { AddressInfo } from 'node:net';
import { INestApplication, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { OtaProviderCode } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { createProductionAdapters } from '../src/ota/adapters/providers';
import { OtaAdapterRegistry } from '../src/ota/adapters/ota-adapter-registry';
import { MockOtaAdapter } from '../src/ota/adapters/testing/mock-ota.adapter';
import { CredentialEncryptionService } from '../src/ota/credential-encryption.service';
import { OtaCredentialAccessService } from '../src/ota/ota-credential-access.service';
import { OtaMappingResolverService } from '../src/ota/ota-mapping-resolver.service';
import { OtaSyncRecorderService } from '../src/ota/ota-sync-recorder.service';
import {
  OtaWebhookPayloadEncryptionService, WEBHOOK_PAYLOAD_RETENTION_MS,
} from '../src/ota/ota-webhook-payload-encryption.service';
import { OTA_WEBHOOK_MAX_BYTES, registerOtaWebhookIngress } from '../src/ota/ota-webhook-ingress';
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

  let scope: Awaited<ReturnType<typeof seed>>;

  beforeAll(async () => {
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
    expect(await prisma.otaWebhookPayload.count({ where: { eventId: stored.id } })).toBe(1);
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
    const fields = event({ externalPropertyId: account.externalPropertyId, guestName: GUEST, notes: GUEST });
    const rooms = fields.rooms.map((room) => ({ ...room, guestPhone: GUEST, paymentCard: GUEST }));
    const body = JSON.stringify({ ...fields, rooms, ordering: { scheme: 'mock.sequence', value: '42', extra: GUEST } });
    await deliver(body, account.accountId.toUpperCase()).expect(202, { accepted: true });
    const receipt = await prisma.otaWebhookEvent.findFirstOrThrow({ where: { accountId: account.accountId } });
    const envelope = await prisma.otaWebhookPayload.findFirstOrThrow({ where: { eventId: receipt.id } });
    const context = { ...account, eventId: receipt.id, payloadHash: receipt.payloadHash };
    const snapshot = app.get(OtaWebhookPayloadEncryptionService).decrypt(envelope, context);
    expect(snapshot).toEqual({
      schemaVersion: 1, externalPropertyId: account.externalPropertyId, externalEventId: fields.externalEventId,
      externalReservationId: fields.externalReservationId, eventType: 'NEW',
      ordering: { scheme: 'mock.sequence', value: '42' },
      checkInDate: fields.checkInDate, checkOutDate: fields.checkOutDate, currency: fields.currency,
      totalAmount: fields.totalAmount, rooms: fields.rooms,
    });
    expect(envelope.expiresAt.getTime() - receipt.receivedAt.getTime()).toBe(WEBHOOK_PAYLOAD_RETENTION_MS);
    expect(await prisma.otaWebhookPayload.count({ where: { eventId: receipt.id } })).toBe(1);
    await expect(prisma.otaWebhookPayload.create({
      data: { ...envelope, tenantId: other.tenantId, accountId: other.accountId, propertyId: other.propertyId },
    })).rejects.toMatchObject({ code: 'P2003' });
    expect(Buffer.from(envelope.ciphertext).includes(Buffer.from(GUEST))).toBe(false);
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
    })).toEqual({ externalPropertyId, externalReservationId, externalEventId, eventType, ordering, schemaVersion: 1 });

    for (const pricing of [{ currency: 'USD' }, { totalAmount: '0.11' }, { priceBasis: 'tax-exclusive' }, { fees: '0.01' }]) {
      const body = JSON.stringify(event({ externalPropertyId, ...pricing }));
      await deliver(body, account.accountId).expect(422, { code: 'OTA_WEBHOOK_MANUAL_REVIEW' });
    }
    expect(await counts(account.accountId)).toEqual({ events: 1, jobs: 1 });
    expect(await prisma.otaWebhookPayload.count({ where: { accountId: account.accountId } })).toBe(1);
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
    await deliver(body, accountId, '0'.repeat(64)).expect(401, { code: 'OTA_WEBHOOK_UNAUTHORIZED' });
    await deliver(body, accountId).expect(202, { accepted: true });
    await deliver(body + '\n', accountId).expect(409, { code: 'OTA_WEBHOOK_EVENT_CONFLICT' });
    if (suffix) {
      const newBody = JSON.stringify(event({ externalPropertyId: account.externalPropertyId, externalEventId: randomUUID() + suffix }));
      await deliver(newBody, accountId).expect(400, { code: 'OTA_WEBHOOK_INVALID_EVENT' });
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
