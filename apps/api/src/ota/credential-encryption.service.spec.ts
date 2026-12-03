import { ConfigService } from '@nestjs/config';
import { CredentialEncryptionService } from './credential-encryption.service';

function key(byte: number): string {
  return Buffer.alloc(32, byte).toString('base64');
}

function config(currentVersion = 1, previous = ''): ConfigService {
  return {
    get: (name: string, fallback?: unknown) => {
      if (name === 'ENCRYPTION_MASTER_KEY') return key(7);
      if (name === 'ENCRYPTION_KEY_VERSION') return currentVersion;
      if (name === 'ENCRYPTION_PREVIOUS_KEYS_JSON') return previous;
      return fallback;
    },
  } as ConfigService;
}

describe('CredentialEncryptionService', () => {
  it('round trips JSON credentials', () => {
    const service = new CredentialEncryptionService(config());
    const encrypted = service.encryptJson(
      { apiKey: 'test-api-key', token: 'test-token' },
      'tenant-1',
      'account-1',
    );
    expect(
      service.decryptJson(encrypted, 'tenant-1', 'account-1'),
    ).toEqual({ apiKey: 'test-api-key', token: 'test-token' });
  });

  it('uses a random nonce for repeated encryption', () => {
    const service = new CredentialEncryptionService(config());
    const first = service.encryptJson({ apiKey: 'same' }, 'tenant-1', 'account-1');
    const second = service.encryptJson({ apiKey: 'same' }, 'tenant-1', 'account-1');
    expect(first.nonce).not.toBe(second.nonce);
  });

  it('rejects tampered ciphertext', () => {
    const service = new CredentialEncryptionService(config());
    const encrypted = service.encryptJson(
      { apiKey: 'test-api-key' },
      'tenant-1',
      'account-1',
    );
    const bytes = Buffer.from(encrypted.ciphertext, 'base64');
    bytes[0] ^= 1;
    expect(() =>
      service.decryptJson(
        { ...encrypted, ciphertext: bytes.toString('base64') },
        'tenant-1',
        'account-1',
      ),
    ).toThrow(/tampered|malformed/i);
  });

  it('rejects malformed and weak encryption keys', () => {
    expect(
      () =>
        new CredentialEncryptionService({
          get: (name: string, fallback?: unknown) =>
            name === 'ENCRYPTION_MASTER_KEY'
              ? 'too-short'
              : name === 'ENCRYPTION_KEY_VERSION'
                ? 1
                : fallback,
        } as ConfigService),
    ).toThrow(/32-byte/);
  });

  it('stores key version and decrypts credentials from a previous key', () => {
    const oldService = new CredentialEncryptionService(config(1));
    const oldEnvelope = oldService.encryptJson(
      { apiKey: 'rotatable' },
      'tenant-1',
      'account-1',
    );

    const rotationConfig = {
      get: (name: string, fallback?: unknown) => {
        if (name === 'ENCRYPTION_MASTER_KEY') return key(8);
        if (name === 'ENCRYPTION_KEY_VERSION') return 2;
        if (name === 'ENCRYPTION_PREVIOUS_KEYS_JSON') {
          return JSON.stringify({ 1: key(7) });
        }
        return fallback;
      },
    } as ConfigService;
    const rotatedService = new CredentialEncryptionService(rotationConfig);

    const plaintext = rotatedService.decryptJson(
      oldEnvelope,
      'tenant-1',
      'account-1',
    );
    const rotatedEnvelope = rotatedService.encryptJson(
      plaintext,
      'tenant-1',
      'account-1',
    );
    expect(rotatedEnvelope.keyVersion).toBe(2);
    expect(
      rotatedService.decryptJson(
        rotatedEnvelope,
        'tenant-1',
        'account-1',
      ),
    ).toEqual({ apiKey: 'rotatable' });
  });
});
