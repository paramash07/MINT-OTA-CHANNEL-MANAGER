import { ConfigService } from '@nestjs/config';
import { createCipheriv, randomBytes, randomUUID } from 'node:crypto';
import { validateEnv } from '../config/env.validation';
import { normalizedWebhookEventSchema } from './adapters/core/normalized-webhook-event';
import { OTA_WEBHOOK_V2_MAX_SNAPSHOT_BYTES } from './ota-webhook-limits';
import { WebhookSnapshotV2, webhookSnapshotV2Schema } from './ota-webhook-snapshot';
import { OtaWebhookPayloadEncryptionService, WEBHOOK_PAYLOAD_RETENTION_MS } from './ota-webhook-payload-encryption.service';

const oldKey = randomBytes(32).toString('base64');
const newKey = randomBytes(32).toString('base64');
const credentialKey = randomBytes(32).toString('base64');
const scope = {
  tenantId: randomUUID(), propertyId: randomUUID(), accountId: randomUUID(),
  eventId: randomUUID(), payloadHash: 'a'.repeat(64),
};
const cancel = {
  schemaVersion: 1, eventType: 'CANCEL', externalPropertyId: 'property', externalReservationId: 'reservation',
  externalEventId: 'event', ordering: { scheme: 'mock.sequence', value: '42' },
} as const;
const v2: WebhookSnapshotV2 = {
  schemaVersion: 2,
  event: cancel,
  provenance: {
    accountCredentialRevision: '9007199254740993',
    tenantRevision: '1',
    provider: {
      id: randomUUID(), code: 'BOOKING_COM', revision: '2', isActive: true,
      adapterId: 'mock.test', adapterVersion: '0.0.0', integrationStatus: 'TEST_ONLY',
    },
    propertyMapping: {
      id: randomUUID(), status: 'ACTIVE', revision: '3', externalPropertyId: cancel.externalPropertyId,
      propertyId: scope.propertyId, propertyRevision: '4',
    },
    rooms: [],
  },
};
const stay = {
  ...cancel, eventType: 'MODIFY', checkInDate: '2028-02-29', checkOutDate: '2028-03-01', currency: 'INR',
  totalAmount: '0.10',
  rooms: [{ externalRoomId: 'room', externalRatePlanId: 'rate', quantity: 1, adults: 1, children: 0,
    nightlyAmounts: { '2028-02-29': '0.10' } }],
};

function config(version: number, entries: { version: number; key: string }[]) {
  return {
    DATABASE_URL: 'postgresql://localhost/test',
    ENCRYPTION_MASTER_KEY: credentialKey,
    OTA_WEBHOOK_PAYLOAD_KEY_VERSION: version,
    OTA_WEBHOOK_PAYLOAD_KEYS_JSON: JSON.stringify(entries),
  };
}

function encryption(version: number, entries: { version: number; key: string }[]) {
  return new OtaWebhookPayloadEncryptionService(new ConfigService(validateEnv(config(version, entries))));
}

describe('normalized webhook snapshot', () => {
  it('accepts a leap-day stay with bounded decimal strings and a minimal cancellation', () => {
    expect(normalizedWebhookEventSchema.parse(stay)).toEqual(stay);
    expect(normalizedWebhookEventSchema.parse(cancel)).toEqual(cancel);
  });

  it.each(['1e3', '-1.00', '0.001', '0001', '10000000000.00', 0.1])('rejects invalid decimal %s', (totalAmount) => {
    expect(normalizedWebhookEventSchema.safeParse({ ...stay, totalAmount }).success).toBe(false);
    expect(normalizedWebhookEventSchema.safeParse({
      ...stay, rooms: [{ ...stay.rooms[0], nightlyAmounts: { '2028-02-29': totalAmount } }],
    }).success).toBe(false);
  });

  it.each(['2027-02-29', '2028-02-30', '2028-02-29T00:00:00Z', '2028-03-01'])('rejects invalid check-in %s', (checkInDate) => {
    expect(normalizedWebhookEventSchema.safeParse({ ...stay, checkInDate }).success).toBe(false);
  });

  it('rejects missing or extra nights and private or unexpected normalized fields', () => {
    expect(normalizedWebhookEventSchema.safeParse({ ...stay, rooms: [{ ...stay.rooms[0], nightlyAmounts: {} }] }).success).toBe(false);
    expect(normalizedWebhookEventSchema.safeParse({ ...stay, rooms: [{ ...stay.rooms[0], nightlyAmounts: {
      ...stay.rooms[0].nightlyAmounts, '2028-03-01': '0.01',
    } }] }).success).toBe(false);
    expect(normalizedWebhookEventSchema.safeParse({ ...cancel, checkInDate: stay.checkInDate }).success).toBe(false);
    expect(normalizedWebhookEventSchema.safeParse({ ...stay, guestName: 'sensitive' }).success).toBe(false);
    expect(normalizedWebhookEventSchema.safeParse({ ...stay, rooms: [{ ...stay.rooms[0], phone: 'sensitive' }] }).success).toBe(false);
  });
});

describe('webhook snapshot encryption and keyring', () => {
  it('round trips encrypted bytes, uses unique nonces, and reads an old envelope after key rotation', () => {
    const first = encryption(1, [{ version: 1, key: oldKey }]);
    const date = new Date();
    const envelope = first.encrypt(cancel, scope, date);
    expect(envelope.ciphertext.includes(Buffer.from(cancel.externalReservationId))).toBe(false);
    expect(envelope.nonce.equals(first.encrypt(cancel, scope, date).nonce)).toBe(false);
    expect(envelope.expiresAt.getTime() - date.getTime()).toBe(WEBHOOK_PAYLOAD_RETENTION_MS);
    const rotated = encryption(2, [{ version: 1, key: oldKey }, { version: 2, key: newKey }]);
    expect(rotated.decrypt(envelope, scope)).toEqual(cancel);
    expect(rotated.encrypt(cancel, scope, date).keyVersion).toBe(2);
  });

  it('reads historical v1 AAD and rotates v2 encryption while retaining both old payload formats', () => {
    const expiresAt = new Date(Date.now() + WEBHOOK_PAYLOAD_RETENTION_MS);
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', Buffer.from(oldKey, 'base64'), nonce);
    cipher.setAAD(Buffer.from(JSON.stringify([
      'mint:ota-webhook-payload', scope.tenantId, scope.propertyId, scope.accountId, scope.eventId,
      1, scope.payloadHash, 1, expiresAt.toISOString(),
    ])));
    const bytes = Buffer.concat([cipher.update(JSON.stringify(cancel), 'utf8'), cipher.final()]);
    const historical = { schemaVersion: 1, keyVersion: 1, expiresAt, nonce, ciphertext: bytes, authTag: cipher.getAuthTag() };
    const before = encryption(1, [{ version: 1, key: oldKey }]);
    const oldV2 = before.encrypt(v2, scope, new Date());
    const rotated = encryption(2, [{ version: 1, key: oldKey }, { version: 2, key: newKey }]);
    expect(rotated.decrypt(historical, scope)).toEqual(cancel);
    expect(rotated.decrypt(oldV2, scope)).toEqual(v2);
    const newV2 = rotated.encrypt(v2, scope, new Date());
    expect(newV2).toMatchObject({ schemaVersion: 2, keyVersion: 2 });
    expect(rotated.decrypt(newV2, scope)).toEqual(v2);
  });

  it('authenticates the V2 provenance bytes and rejects noncanonical revisions', () => {
    const service = encryption(1, [{ version: 1, key: oldKey }]);
    const envelope = service.encrypt(v2, scope, new Date());
    const revisionOffset = JSON.stringify(webhookSnapshotV2Schema.parse(v2)).indexOf(v2.provenance.accountCredentialRevision);
    expect(revisionOffset).toBeGreaterThan(0);
    const ciphertext = Buffer.from(envelope.ciphertext);
    ciphertext[revisionOffset] ^= '9'.charCodeAt(0) ^ '8'.charCodeAt(0);
    expect(() => service.decrypt({ ...envelope, ciphertext }, scope)).toThrow(/unauthenticated/);
    expect(() => service.decrypt({ ...envelope, schemaVersion: 1 }, scope)).toThrow(/unauthenticated/);
    for (const value of ['0', '01', '-1', '1e2', '9223372036854775808', 3]) {
      expect(() => service.encrypt({
        ...v2, provenance: { ...v2.provenance, accountCredentialRevision: value as string },
      }, scope, new Date())).toThrow(/unauthenticated/);
    }
  });

  it('matches the calculated V2 overhead and enforces the exact ciphertext boundary', () => {
    const maximumRevision = '9223372036854775807';
    const externalRoomId = '\u0800'.repeat(150);
    const externalRatePlanId = '\u0801'.repeat(150);
    const mapping = {
      id: randomUUID(), revision: maximumRevision, status: 'INACTIVE' as const,
      roomTypeId: randomUUID(), roomTypeRevision: maximumRevision, roomTypeActive: false,
    };
    const roomEvidence = {
      externalRoomId, identityRevision: maximumRevision, mapping,
      ratePlan: {
        externalRatePlanId, identityRevision: maximumRevision,
        mapping: {
          ...mapping, ratePlanId: randomUUID(), ratePlanRevision: maximumRevision,
          ratePlanActive: false, ratePlanRoomTypeId: mapping.roomTypeId,
        },
      },
    };
    const days = Array.from({ length: 200 }, (_, index) => new Date(Date.UTC(2027, 0, index + 1)).toISOString().slice(0, 10));
    const room = {
      externalRoomId, externalRatePlanId, quantity: 1, adults: 1, children: 0,
      nightlyAmounts: Object.fromEntries(days.map((day) => [day, '0.00'])),
    };
    const externalPropertyId = externalRoomId;
    const snapshot = {
      schemaVersion: 2,
      event: {
        schemaVersion: 1, eventType: 'NEW', externalPropertyId, externalEventId: null,
        externalReservationId: 'reservation', checkInDate: '2027-01-01', checkOutDate: '2027-07-20',
        currency: 'INR', totalAmount: '0.00', rooms: Array.from({ length: 50 }, () => ({ ...room })),
      },
      provenance: {
        accountCredentialRevision: maximumRevision, tenantRevision: maximumRevision,
        provider: {
          ...v2.provenance.provider, revision: maximumRevision, adapterId: 'a'.repeat(64),
          adapterVersion: `${'1'.repeat(28)}.1.1`,
        },
        propertyMapping: {
          ...v2.provenance.propertyMapping, externalPropertyId, revision: maximumRevision, propertyRevision: maximumRevision,
        },
        rooms: Array.from({ length: 50 }, () => roomEvidence),
      },
    } satisfies WebhookSnapshotV2;
    const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
    expect(bytes(roomEvidence)).toBe(1666);
    expect(bytes(snapshot) - bytes(snapshot.event)).toBe(84_464);
    let spare = OTA_WEBHOOK_V2_MAX_SNAPSHOT_BYTES - bytes(snapshot);
    snapshot.event.rooms = snapshot.event.rooms.map((entry) => ({
      ...entry,
      nightlyAmounts: Object.fromEntries(days.map((day) => {
        const extra = Math.min(spare, 9);
        spare -= extra;
        return [day, extra ? `${'1'.repeat(extra + 1)}.00` : '0.00'];
      })),
    }));
    expect(spare).toBe(0);
    const service = encryption(1, [{ version: 1, key: oldKey }]);
    const receivedAt = new Date();
    const envelope = service.encrypt(snapshot, scope, receivedAt);
    expect(envelope.ciphertext.length).toBe(OTA_WEBHOOK_V2_MAX_SNAPSHOT_BYTES);
    expect(service.decrypt(envelope, scope)).toEqual(snapshot);
    snapshot.event.externalReservationId += 'x';
    expect(() => service.encrypt(snapshot, scope, receivedAt)).toThrow('OTA webhook snapshot is too large');
    const oversized = Buffer.concat([envelope.ciphertext, Buffer.alloc(1)]);
    expect(() => service.decrypt({ ...envelope, ciphertext: oversized }, scope)).toThrow(/unauthenticated/);
  });

  it('rejects ciphertext and tag tampering, changed AAD, unknown versions, and expired envelopes', () => {
    const service = encryption(1, [{ version: 1, key: oldKey }]);
    const envelope = service.encrypt(cancel, scope, new Date());
    const ciphertext = Buffer.from(envelope.ciphertext);
    ciphertext[0] ^= 1;
    expect(() => service.decrypt({ ...envelope, ciphertext }, scope)).toThrow(/unauthenticated/);
    const authTag = Buffer.from(envelope.authTag);
    authTag[0] ^= 1;
    expect(() => service.decrypt({ ...envelope, authTag }, scope)).toThrow(/unauthenticated/);
    for (const key of Object.keys(scope) as (keyof typeof scope)[]) {
      expect(() => service.decrypt({ ...envelope }, { ...scope, [key]: 'changed' })).toThrow(/unauthenticated/);
    }
    expect(() => service.decrypt({ ...envelope, schemaVersion: 2 }, scope)).toThrow(/unauthenticated/);
    expect(() => service.decrypt({ ...envelope, expiresAt: new Date(envelope.expiresAt.getTime() + 1) }, scope))
      .toThrow(/unauthenticated/);
    expect(() => service.decrypt({ ...envelope, keyVersion: 2 }, scope)).toThrow(/key version is unavailable/);
    const expired = service.encrypt(cancel, scope, new Date(Date.now() - WEBHOOK_PAYLOAD_RETENTION_MS - 1));
    expect(() => service.decrypt(expired, scope)).toThrow(/expired/);
  });

  it('fails closed without payload keys and rejects partial or malformed settings without echoing values', () => {
    const unavailable = new OtaWebhookPayloadEncryptionService(new ConfigService());
    expect(() => unavailable.encrypt(cancel, scope, new Date())).toThrow('OTA webhook payload encryption is unavailable');
    const base = config(1, [{ version: 1, key: oldKey }]);
    for (const candidate of [
      { ...base, OTA_WEBHOOK_PAYLOAD_KEYS_JSON: undefined },
      { ...base, OTA_WEBHOOK_PAYLOAD_KEY_VERSION: undefined },
      { ...base, OTA_WEBHOOK_PAYLOAD_KEY_VERSION: '1e0' },
      { ...base, OTA_WEBHOOK_PAYLOAD_KEYS_JSON: '{private-malformed-payload' },
      config(1, [{ version: 1, key: 'x' }]),
      config(1, [{ version: 1, key: Buffer.alloc(32).toString('base64') }]),
      config(1, [{ version: 1, key: credentialKey }]),
      { ...base, ENCRYPTION_PREVIOUS_KEYS_JSON: JSON.stringify({ 2: oldKey }) },
      config(1, [{ version: 2, key: oldKey }]),
      config(1, [{ version: 1, key: oldKey }, { version: 1, key: newKey }]),
      config(1, [{ version: 1, key: oldKey }, { version: 2, key: oldKey }]),
    ]) {
      expect(() => validateEnv(candidate)).toThrow(/^Invalid OTA webhook payload encryption key configuration$/);
    }
  });
});
