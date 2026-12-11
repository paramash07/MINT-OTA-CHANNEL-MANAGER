import { ConfigService } from '@nestjs/config';
import { randomBytes, randomUUID } from 'node:crypto';
import { validateEnv } from '../config/env.validation';
import { normalizedWebhookEventSchema } from './adapters/core/normalized-webhook-event';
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
