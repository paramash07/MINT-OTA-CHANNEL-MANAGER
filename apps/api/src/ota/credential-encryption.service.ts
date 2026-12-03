import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createCipheriv, createDecipheriv, randomBytes } from 'crypto';

export interface EncryptedCredentialEnvelope {
  ciphertext: string;
  nonce: string;
  authTag: string;
  keyVersion: number;
}

@Injectable()
export class CredentialEncryptionService {
  private readonly currentKeyVersion: number;
  private readonly keys: Map<number, Buffer>;

  constructor(private readonly configService: ConfigService) {
    this.currentKeyVersion = this.configService.get<number>('ENCRYPTION_KEY_VERSION', 1);
    this.keys = new Map();

    this.keys.set(
      this.currentKeyVersion,
      this.decodeKey(
        this.configService.get<string>('ENCRYPTION_MASTER_KEY'),
        `current key version ${this.currentKeyVersion}`,
      ),
    );

    const previousJson =
      this.configService.get<string>('ENCRYPTION_PREVIOUS_KEYS_JSON', '') || '';
    if (previousJson) {
      let previous: unknown;
      try {
        previous = JSON.parse(previousJson);
      } catch {
        throw new Error('ENCRYPTION_PREVIOUS_KEYS_JSON is malformed');
      }
      if (!previous || typeof previous !== 'object' || Array.isArray(previous)) {
        throw new Error('ENCRYPTION_PREVIOUS_KEYS_JSON must be a JSON object');
      }
      for (const [versionText, encoded] of Object.entries(previous)) {
        if (!/^[1-9]\d*$/.test(versionText) || typeof encoded !== 'string') {
          throw new Error('ENCRYPTION_PREVIOUS_KEYS_JSON contains an invalid entry');
        }
        const version = Number(versionText);
        if (!Number.isSafeInteger(version)) {
          throw new Error('ENCRYPTION_PREVIOUS_KEYS_JSON contains an invalid key version');
        }
        this.keys.set(version, this.decodeKey(encoded, `key version ${version}`));
      }
    }
  }

  getCurrentKeyVersion(): number {
    return this.currentKeyVersion;
  }

  encryptJson(
    value: Record<string, unknown>,
    tenantId: string,
    accountId: string,
  ): EncryptedCredentialEnvelope {
    const serialized = JSON.stringify(value);
    if (serialized.length > 16384) {
      throw new Error('OTA credentials payload is too large');
    }
    const nonce = randomBytes(12);
    const cipher = createCipheriv(
      'aes-256-gcm',
      this.requireKey(this.currentKeyVersion),
      nonce,
    );
    cipher.setAAD(this.aad(tenantId, accountId, this.currentKeyVersion));
    const ciphertext = Buffer.concat([
      cipher.update(serialized, 'utf8'),
      cipher.final(),
    ]);
    const authTag = cipher.getAuthTag();

    return {
      ciphertext: ciphertext.toString('base64'),
      nonce: nonce.toString('base64'),
      authTag: authTag.toString('base64'),
      keyVersion: this.currentKeyVersion,
    };
  }

  decryptJson(
    envelope: EncryptedCredentialEnvelope,
    tenantId: string,
    accountId: string,
  ): Record<string, unknown> {
    const nonce = this.decodeFixed(envelope.nonce, 12, 'nonce');
    const authTag = this.decodeFixed(envelope.authTag, 16, 'authentication tag');
    let ciphertext: Buffer;
    try {
      ciphertext = Buffer.from(envelope.ciphertext, 'base64');
      if (
        ciphertext.length < 1 ||
        ciphertext.length > 16384 ||
        ciphertext.toString('base64') !== envelope.ciphertext
      ) {
        throw new Error('malformed');
      }
    } catch {
      throw new Error('Malformed OTA credential ciphertext');
    }

    const key = this.requireKey(envelope.keyVersion);
    const decipher = createDecipheriv('aes-256-gcm', key, nonce);
    decipher.setAAD(this.aad(tenantId, accountId, envelope.keyVersion));
    decipher.setAuthTag(authTag);

    let plaintext: Buffer;
    try {
      plaintext = Buffer.concat([
        decipher.update(ciphertext),
        decipher.final(),
      ]);
    } catch {
      throw new Error('OTA credential ciphertext is malformed or tampered');
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(plaintext.toString('utf8'));
    } catch {
      throw new Error('OTA credential plaintext is malformed');
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('OTA credentials must be a JSON object');
    }
    return parsed as Record<string, unknown>;
  }

  private aad(tenantId: string, accountId: string, keyVersion: number): Buffer {
    return Buffer.from(
      `mint:ota-credentials:${tenantId}:${accountId}:v${keyVersion}`,
      'utf8',
    );
  }

  private requireKey(version: number): Buffer {
    const key = this.keys.get(version);
    if (!key) {
      throw new Error(`No encryption key is configured for key version ${version}`);
    }
    return key;
  }

  private decodeKey(encoded: string | undefined, label: string): Buffer {
    if (!encoded) {
      throw new Error(`Encryption key is missing for ${label}`);
    }
    const key = Buffer.from(encoded, 'base64');
    if (key.length !== 32 || key.toString('base64') !== encoded) {
      throw new Error(`Encryption key must be a valid base64-encoded 32-byte key (${label})`);
    }
    return key;
  }

  private decodeFixed(encoded: string, length: number, label: string): Buffer {
    const value = Buffer.from(encoded, 'base64');
    if (value.length !== length || value.toString('base64') !== encoded) {
      throw new Error(`Malformed OTA credential ${label}`);
    }
    return value;
  }
}
