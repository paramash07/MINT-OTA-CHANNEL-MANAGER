import { ConflictException, ForbiddenException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Permission, ROLE_PERMISSIONS, UserRole } from '@mint/shared';
import { CredentialEncryptionService } from './credential-encryption.service';
import { OtaAccountsService } from './ota-accounts.service';
import { OtaPropertyMappingsService } from './ota-property-mappings.service';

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
          $queryRaw: jest.fn().mockResolvedValue([{ id: 'property-1' }]),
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
      new OtaPropertyMappingsService(prisma as never, { record: jest.fn() } as never),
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
      new OtaPropertyMappingsService(prisma as never, { record: jest.fn() } as never),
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
      new OtaPropertyMappingsService(prisma as never, { record: jest.fn() } as never),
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
      new OtaPropertyMappingsService(prisma as never, { record: jest.fn() } as never),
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

describe('OtaAccountsService property-mapping side effects', () => {
  const originalManagerPermissions = ROLE_PERMISSIONS[UserRole.PROPERTY_MANAGER];
  // A role that can manage OTA accounts but not OTA mappings.
  const accountsOnlyTenant = {
    tenantId: 'tenant-1',
    userId: 'user-2',
    role: UserRole.PROPERTY_MANAGER,
    propertyIds: ['property-1'],
  } as never;

  beforeEach(() => {
    ROLE_PERMISSIONS[UserRole.PROPERTY_MANAGER] = originalManagerPermissions.filter(
      (permission) => permission !== Permission.OTA_MAPPINGS_WRITE,
    );
  });
  afterEach(() => {
    ROLE_PERMISSIONS[UserRole.PROPERTY_MANAGER] = originalManagerPermissions;
  });

  function setup(existingMapping: Record<string, unknown> | null = null, conflict = false) {
    const mappingRow = (data: Record<string, unknown>) => ({
      id: 'mapping-1',
      tenantId: 'tenant-1',
      accountId: 'account-1',
      propertyId: 'property-1',
      externalPropertyName: null,
      status: 'ACTIVE',
      createdAt: new Date(),
      updatedAt: new Date(),
      account: safeAccount(),
      ...existingMapping,
      ...data,
    });
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: 'account-1' }]),
      $executeRaw: jest.fn().mockResolvedValue(1),
      otaChannelAccount: {
        create: jest.fn().mockResolvedValue(safeAccount()),
        update: jest.fn().mockResolvedValue(safeAccount()),
      },
      otaPropertyMapping: {
        findUnique: jest
          .fn()
          .mockResolvedValue(existingMapping ? mappingRow({}) : null),
        findFirst: jest.fn().mockResolvedValue(conflict ? { id: 'other' } : null),
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => mappingRow(data)),
        update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => mappingRow(data)),
      },
    };
    const prisma = {
      property: { findFirst: jest.fn().mockResolvedValue({ id: 'property-1' }) },
      otaProvider: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'provider-1',
          code: 'BOOKING_COM',
          name: 'Booking.com',
        }),
      },
      otaChannelAccount: {
        findFirst: jest.fn().mockResolvedValue(safeAccount()),
        findUniqueOrThrow: jest.fn().mockResolvedValue(safeAccount()),
      },
      $transaction: jest.fn(async (callback: (client: unknown) => unknown) => callback(tx)),
    };
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const service = new OtaAccountsService(
      prisma as never,
      audit as never,
      encryptionService(),
      new OtaPropertyMappingsService(prisma as never, audit as never),
    );
    return { service, prisma, tx, audit };
  }

  it('rejects account creation with a mapping when only OTA_ACCOUNTS_WRITE is held', async () => {
    const { service, prisma } = setup();

    await expect(
      service.createAccount(accountsOnlyTenant, 'property-1', {
        providerCode: 'BOOKING_COM',
        externalPropertyId: 'ext-1',
      } as never),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('rejects account updates that touch the mapping when only OTA_ACCOUNTS_WRITE is held', async () => {
    const { service, prisma } = setup({ externalPropertyId: 'ext-1' });

    for (const dto of [{ externalPropertyId: 'ext-2' }, { externalPropertyName: 'Renamed' }]) {
      await expect(
        service.updateAccount(accountsOnlyTenant, 'property-1', 'account-1', dto),
      ).rejects.toBeInstanceOf(ForbiddenException);
    }
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('still allows account-only creation and updates without OTA_MAPPINGS_WRITE', async () => {
    const { service, tx } = setup();

    await service.createAccount(accountsOnlyTenant, 'property-1', {
      providerCode: 'BOOKING_COM',
    } as never);
    await service.updateAccount(accountsOnlyTenant, 'property-1', 'account-1', {});

    expect(tx.otaPropertyMapping.create).not.toHaveBeenCalled();
    expect(tx.otaPropertyMapping.update).not.toHaveBeenCalled();
  });

  it('does not reactivate an INACTIVE mapping through an account update', async () => {
    const { service, tx, audit } = setup({ externalPropertyId: 'ext-1', status: 'INACTIVE' });

    await service.updateAccount(tenant, 'property-1', 'account-1', {
      externalPropertyId: 'ext-2',
    });

    expect(tx.otaPropertyMapping.findFirst).not.toHaveBeenCalled();
    expect(tx.otaPropertyMapping.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { externalPropertyId: 'ext-2', externalPropertyName: null },
      }),
    );
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'OTA_PROPERTY_MAPPING_UPDATED',
        metadata: expect.objectContaining({ status: 'INACTIVE' }),
      }),
    );
  });

  it('applies duplicate external ID checks when creating an account with a mapping', async () => {
    const { service, audit } = setup(null, true);

    await expect(
      service.createAccount(tenant, 'property-1', {
        providerCode: 'BOOKING_COM',
        externalPropertyId: 'ext-1',
      } as never),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('requires externalPropertyId when only a name is sent on account creation', async () => {
    const { service } = setup();

    await expect(
      service.createAccount(tenant, 'property-1', {
        providerCode: 'BOOKING_COM',
        externalPropertyName: 'Name only',
      } as never),
    ).rejects.toThrow(/externalPropertyId is required/);
  });
});
