import { ConfigService } from '@nestjs/config';
import { CredentialEncryptionService } from './credential-encryption.service';
import { OtaAccountsService } from './ota-accounts.service';

const tenant = {
  tenantId: 'tenant-1',
  userId: 'user-1',
  role: 'TENANT_OWNER',
  propertyIds: ['property-1'],
} as never;

function encryptionService(): CredentialEncryptionService {
  const key = Buffer.alloc(32, 3).toString('base64');
  return new CredentialEncryptionService({
    get: (name: string, fallback?: unknown) =>
      name === 'ENCRYPTION_MASTER_KEY'
        ? key
        : name === 'ENCRYPTION_KEY_VERSION'
          ? 1
          : fallback,
  } as ConfigService);
}

function safeAccount(overrides: Record<string, unknown> = {}) {
  return {
    id: 'account-1',
    tenantId: 'tenant-1',
    propertyId: 'property-1',
    providerId: 'provider-1',
    status: 'DISCONNECTED',
    credentialKeyVersion: null,
    credentialsUpdatedAt: null,
    credentialsRevokedAt: null,
    lastHealthCheckAt: null,
    lastSuccessfulSyncAt: null,
    lastErrorCode: null,
    createdAt: new Date('2026-12-03T00:00:00Z'),
    updatedAt: new Date('2026-12-03T00:00:00Z'),
    provider: { id: 'provider-1', code: 'BOOKING_COM', name: 'Booking.com' },
    propertyMappings: [],
    ...overrides,
  };
}

describe('OtaAccountsService', () => {
  it('creates a non-sensitive account and never exposes credentials', async () => {
    const created = safeAccount();
    const prisma = {
      property: { findFirst: jest.fn().mockResolvedValue({ id: 'property-1' }) },
      otaProvider: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'provider-1',
          code: 'BOOKING_COM',
          name: 'Booking.com',
        }),
      },
      $transaction: jest.fn(async (callback: (tx: unknown) => unknown) =>
        callback({
          otaChannelAccount: {
            create: jest.fn().mockResolvedValue(created),
          },
          otaPropertyMapping: {
            create: jest.fn().mockResolvedValue({}),
          },
        }),
      ),
      otaChannelAccount: {
        findUniqueOrThrow: jest.fn().mockResolvedValue(created),
      },
    };
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const service = new OtaAccountsService(
      prisma as never,
      audit as never,
      encryptionService(),
    );

    const result = await service.createAccount(
      tenant,
      'property-1',
      {
        providerCode: 'BOOKING_COM',
        credentials: { apiKey: 'test-only', token: 'test-only' },
      } as never,
    );

    expect(result.id).toBe('account-1');
    expect(result).not.toHaveProperty('encryptedCredentials');
    expect(result).not.toHaveProperty('credentialNonce');
    expect(result).not.toHaveProperty('credentialAuthTag');
    expect(audit.record).toHaveBeenCalledWith(
      expect.not.objectContaining({
        metadata: expect.objectContaining({
          apiKey: expect.anything(),
          token: expect.anything(),
        }),
      }),
    );
  });

  it('prevents cross-tenant account access', async () => {
    const prisma = {
      property: { findFirst: jest.fn().mockResolvedValue({ id: 'property-1' }) },
      otaChannelAccount: { findFirst: jest.fn().mockResolvedValue(null) },
    };
    const service = new OtaAccountsService(
      prisma as never,
      { record: jest.fn() } as never,
      encryptionService(),
    );

    await expect(
      service.getAccount(
        {
          tenantId: 'tenant-2',
          userId: 'user-1',
          role: 'TENANT_OWNER',
          propertyIds: ['property-1'],
        } as never,
        'property-1',
        'account-1',
      ),
    ).rejects.toThrow(/Property not found|OTA channel account not found/);
  });

  it('updates credentials and revokes disconnect state', async () => {
    const account = safeAccount();
    const prisma = {
      property: { findFirst: jest.fn().mockResolvedValue({ id: 'property-1' }) },
      otaChannelAccount: {
        findFirst: jest.fn().mockResolvedValue(account),
        update: jest.fn().mockResolvedValue(account),
      },
    };
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const service = new OtaAccountsService(
      prisma as never,
      audit as never,
      encryptionService(),
    );

    await service.updateCredentials(
      tenant,
      'property-1',
      'account-1',
      { credentials: { apiKey: 'test-only' } },
    );
    expect(prisma.otaChannelAccount.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          encryptedCredentials: expect.any(String),
          credentialNonce: expect.any(String),
          credentialAuthTag: expect.any(String),
          credentialsRevokedAt: null,
        }),
      }),
    );

    await service.disconnect(
      tenant,
      'property-1',
      'account-1',
    );
    expect(prisma.otaChannelAccount.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'DISCONNECTED',
          encryptedCredentials: null,
          credentialNonce: null,
          credentialAuthTag: null,
        }),
      }),
    );
  });

  it('requires credentials before activation', async () => {
    const prisma = {
      property: { findFirst: jest.fn().mockResolvedValue({ id: 'property-1' }) },
      otaChannelAccount: {
        findFirst: jest.fn().mockResolvedValue(safeAccount()),
        update: jest.fn(),
      },
    };
    const service = new OtaAccountsService(
      prisma as never,
      { record: jest.fn() } as never,
      encryptionService(),
    );

    await expect(
      service.setActive(
        tenant,
        'property-1',
        'account-1',
        true,
      ),
    ).rejects.toThrow(/Credentials are required/);
  });
});
