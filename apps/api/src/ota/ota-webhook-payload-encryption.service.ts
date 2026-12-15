import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { readWebhookPayloadKeyring, WebhookPayloadKeyring } from '../config/webhook-payload-keyring';
import { normalizedWebhookEventSchema } from './adapters/core/normalized-webhook-event';
import { OTA_WEBHOOK_V1_MAX_SNAPSHOT_BYTES, OTA_WEBHOOK_V2_MAX_SNAPSHOT_BYTES } from './ota-webhook-limits';
import { WebhookSnapshot, webhookSnapshotV2Schema } from './ota-webhook-snapshot';

export const WEBHOOK_PAYLOAD_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

interface WebhookPayloadScope {
  tenantId: string;
  propertyId: string;
  accountId: string;
  eventId: string;
  payloadHash: string;
}

interface WebhookPayloadEnvelope {
  ciphertext: Buffer | Uint8Array;
  nonce: Buffer | Uint8Array;
  authTag: Buffer | Uint8Array;
  schemaVersion: number;
  keyVersion: number;
  expiresAt: Date;
}

@Injectable()
export class OtaWebhookPayloadEncryptionService {
  private readonly keyring: WebhookPayloadKeyring | undefined;

  constructor(config: ConfigService) {
    this.keyring = readWebhookPayloadKeyring(
      config.get<number | string>('OTA_WEBHOOK_PAYLOAD_KEY_VERSION'),
      config.get<string>('OTA_WEBHOOK_PAYLOAD_KEYS_JSON'),
      config.get<string>('ENCRYPTION_MASTER_KEY', ''),
      config.get<string>('ENCRYPTION_PREVIOUS_KEYS_JSON', ''),
    );
  }

  encrypt(event: WebhookSnapshot, scope: WebhookPayloadScope, receivedAt: Date) {
    if (!this.keyring) throw new Error('OTA webhook payload encryption is unavailable');
    const snapshot = event.schemaVersion === 2 ? webhookSnapshotV2Schema.safeParse(event) : undefined;
    if (snapshot?.success === false || (snapshot && snapshot.data.provenance.propertyMapping.propertyId !== scope.propertyId)) {
      throw new Error('OTA webhook payload is invalid or unauthenticated');
    }
    const plaintext = Buffer.from(JSON.stringify(snapshot?.data ?? event), 'utf8');
    try {
      if (plaintext.length > this.snapshotByteLimit(event.schemaVersion)) throw new Error('OTA webhook snapshot is too large');
      const { currentVersion: keyVersion, keys } = this.keyring;
      const schemaVersion = event.schemaVersion;
      const expiresAt = new Date(receivedAt.getTime() + WEBHOOK_PAYLOAD_RETENTION_MS);
      const nonce = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', keys.get(keyVersion)!, nonce);
      cipher.setAAD(this.aad(scope, schemaVersion, keyVersion, expiresAt));
      const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
      return { schemaVersion, keyVersion, expiresAt, nonce, authTag: cipher.getAuthTag(), ciphertext };
    } finally {
      plaintext.fill(0);
    }
  }

  /** For authorized future processing. No API endpoint exposes decrypted snapshots. */
  decrypt(envelope: WebhookPayloadEnvelope, scope: WebhookPayloadScope): WebhookSnapshot {
    const { schemaVersion, keyVersion, expiresAt, nonce, authTag, ciphertext } = envelope;
    const key = this.keyring?.keys.get(keyVersion);
    if (!key) throw new Error('OTA webhook payload key version is unavailable');
    if (expiresAt.getTime() <= Date.now()) throw new Error('OTA webhook payload has expired');

    try {
      if (nonce.length !== 12 || authTag.length !== 16 || ciphertext.length < 1 ||
          ciphertext.length > this.snapshotByteLimit(schemaVersion)) {
        throw new Error();
      }
      const decipher = createDecipheriv('aes-256-gcm', key, nonce);
      decipher.setAAD(this.aad(scope, schemaVersion, keyVersion, expiresAt));
      decipher.setAuthTag(authTag);
      const first = decipher.update(ciphertext);
      try {
        const last = decipher.final();
        const plaintext = Buffer.concat([first, last]);
        last.fill(0);
        try {
          const json: unknown = JSON.parse(plaintext.toString('utf8'));
          const event = schemaVersion === 2 ? webhookSnapshotV2Schema.parse(json) : normalizedWebhookEventSchema.parse(json);
          if (event.schemaVersion !== schemaVersion ||
              (event.schemaVersion === 2 && event.provenance.propertyMapping.propertyId !== scope.propertyId)) throw new Error();
          return event;
        } finally {
          plaintext.fill(0);
        }
      } finally {
        first.fill(0);
      }
    } catch {
      throw new Error('OTA webhook payload is invalid or unauthenticated');
    }
  }

  private snapshotByteLimit(schemaVersion: number): number {
    return schemaVersion === 2 ? OTA_WEBHOOK_V2_MAX_SNAPSHOT_BYTES : OTA_WEBHOOK_V1_MAX_SNAPSHOT_BYTES;
  }

  private aad(scope: WebhookPayloadScope, schemaVersion: number, keyVersion: number, expiresAt: Date): Buffer {
    return Buffer.from(JSON.stringify([
      'mint:ota-webhook-payload', scope.tenantId, scope.propertyId, scope.accountId, scope.eventId,
      schemaVersion, scope.payloadHash, keyVersion, expiresAt.toISOString(),
    ]), 'utf8');
  }
}
