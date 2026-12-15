import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { OtaPropertyMappingsService } from './ota-property-mappings.service';

const tenant = {
  tenantId: 'tenant-1',
  userId: 'user-1',
  role: 'TENANT_OWNER',
  propertyIds: ['property-1'],
} as never;

const account = {
  id: 'account-1',
  providerId: 'provider-1',
  provider: { code: 'BOOKING_COM' },
};

function mapping(overrides: Record<string, unknown> = {}) {
  return {
    id: 'mapping-1',
    tenantId: 'tenant-1',
    accountId: 'account-1',
    propertyId: 'property-1',
    externalPropertyId: 'ext-1',
    externalPropertyName: 'Resort',
    status: 'ACTIVE',
    createdAt: new Date('2026-12-04T00:00:00Z'),
    updatedAt: new Date('2026-12-04T00:00:00Z'),
    account: {
      id: 'account-1',
      status: 'DISCONNECTED',
      provider: { id: 'provider-1', code: 'BOOKING_COM', name: 'Booking.com' },
    },
    ...overrides,
  };
}

function setup(options: {
  existing?: ReturnType<typeof mapping> | null;
  conflict?: { id: string } | null;
  accountFound?: boolean;
} = {}) {
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([{ id: 'account-1' }]),
    $executeRaw: jest.fn().mockResolvedValue(1),
    otaPropertyMapping: {
      findUnique: jest.fn().mockResolvedValue(options.existing ?? null),
      findFirst: jest.fn().mockResolvedValue(options.conflict ?? null),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) =>
        mapping(data),
      ),
      update: jest.fn(async ({ data }: { data: Record<string, unknown> }) =>
        mapping({ ...(options.existing ?? {}), ...data }),
      ),
    },
  };
  const prisma = {
    property: { findFirst: jest.fn().mockResolvedValue({ id: 'property-1' }) },
    otaChannelAccount: {
      findFirst: jest
        .fn()
        .mockResolvedValue(options.accountFound === false ? null : account),
    },
    otaPropertyMapping: {
      findUnique: jest.fn().mockResolvedValue(options.existing ?? null),
      findMany: jest.fn().mockResolvedValue([]),
    },
    $transaction: jest.fn(async (callback: (client: unknown) => unknown) =>
      callback(tx),
    ),
  };
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const service = new OtaPropertyMappingsService(prisma as never, audit as never);
  return { service, prisma, tx, audit };
}

describe('OtaPropertyMappingsService', () => {
  it('creates an ACTIVE mapping with trimmed values and audits it', async () => {
    const { service, tx, audit } = setup();

    const result = await service.upsertMapping(
      tenant,
      'property-1',
      'account-1',
      { externalPropertyId: '  ext-1  ', externalPropertyName: '  ' },
      '127.0.0.1',
    );

    expect(tx.$executeRaw).toHaveBeenCalled();
    expect(tx.otaPropertyMapping.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          tenantId: 'tenant-1',
          externalPropertyId: 'ext-1',
          status: 'ACTIVE',
          accountId: { not: 'account-1' },
          account: { providerId: 'provider-1' },
        }),
      }),
    );
    expect(tx.otaPropertyMapping.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          tenantId: 'tenant-1',
          externalPropertyId: 'ext-1',
          externalPropertyName: null,
          status: 'ACTIVE',
        }),
      }),
    );
    expect(result.status).toBe('ACTIVE');
    expect(result).not.toHaveProperty('account');
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'OTA_PROPERTY_MAPPING_CREATED',
        resourceType: 'OtaPropertyMapping',
        tenantId: 'tenant-1',
      }),
    );
  });

  it('rejects an external ID already active on another property of the tenant', async () => {
    const { service, tx, audit } = setup({ conflict: { id: 'other-mapping' } });

    await expect(
      service.upsertMapping(tenant, 'property-1', 'account-1', {
        externalPropertyId: 'ext-1',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(tx.otaPropertyMapping.create).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('updates an inactive mapping without reactivating or running the duplicate check', async () => {
    const existing = mapping({ status: 'INACTIVE' });
    const { service, tx, audit } = setup({ existing });

    const result = await service.upsertMapping(tenant, 'property-1', 'account-1', {
      externalPropertyId: 'ext-2',
    });

    expect(tx.otaPropertyMapping.findFirst).not.toHaveBeenCalled();
    expect(tx.otaPropertyMapping.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { externalPropertyId: 'ext-2', externalPropertyName: null },
      }),
    );
    expect(result.status).toBe('INACTIVE');
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'OTA_PROPERTY_MAPPING_UPDATED',
        metadata: expect.objectContaining({ previousExternalPropertyId: 'ext-1' }),
      }),
    );
  });

  it('treats an unchanged upsert as a no-op without an audit entry', async () => {
    const { service, tx, audit } = setup({ existing: mapping() });

    await service.upsertMapping(tenant, 'property-1', 'account-1', {
      externalPropertyId: 'ext-1',
      externalPropertyName: 'Resort',
    });

    expect(tx.otaPropertyMapping.update).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('maps a unique-constraint race to 409', async () => {
    const { service, tx } = setup();
    tx.otaPropertyMapping.create.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('duplicate', {
        code: 'P2002',
        clientVersion: 'test',
      }),
    );

    await expect(
      service.upsertMapping(tenant, 'property-1', 'account-1', {
        externalPropertyId: 'ext-1',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('deactivates without a duplicate check and audits the status change', async () => {
    const { service, tx, audit } = setup({ existing: mapping() });

    const result = await service.setStatus(
      tenant,
      'property-1',
      'account-1',
      'INACTIVE',
    );

    expect(tx.otaPropertyMapping.findFirst).not.toHaveBeenCalled();
    expect(result.status).toBe('INACTIVE');
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'OTA_PROPERTY_MAPPING_DEACTIVATED',
        metadata: expect.objectContaining({ previousStatus: 'ACTIVE', status: 'INACTIVE' }),
      }),
    );
  });

  it('re-checks duplicates before reactivating', async () => {
    const { service, tx } = setup({
      existing: mapping({ status: 'INACTIVE' }),
      conflict: { id: 'other-mapping' },
    });

    await expect(
      service.setStatus(tenant, 'property-1', 'account-1', 'ACTIVE'),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(tx.otaPropertyMapping.update).not.toHaveBeenCalled();
  });

  it('does not audit a status change that is already in effect', async () => {
    const { service, tx, audit } = setup({ existing: mapping() });

    await service.setStatus(tenant, 'property-1', 'account-1', 'ACTIVE');

    expect(tx.otaPropertyMapping.update).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('returns 404 when changing status of a missing mapping', async () => {
    const { service } = setup({ existing: null });

    await expect(
      service.setStatus(tenant, 'property-1', 'account-1', 'INACTIVE'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('scopes account lookups to the tenant and property', async () => {
    const { service, prisma } = setup({ accountFound: false });

    await expect(
      service.getMapping(tenant, 'property-1', 'account-1'),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.otaChannelAccount.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'account-1', tenantId: 'tenant-1', propertyId: 'property-1' },
      }),
    );
  });

  it('forbids non-admin users without access to the property', async () => {
    const { service, prisma } = setup();
    const manager = {
      tenantId: 'tenant-1',
      userId: 'user-2',
      role: 'PROPERTY_MANAGER',
      propertyIds: ['property-2'],
    } as never;

    await expect(
      service.listMappings(manager, 'property-1', {}),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.otaPropertyMapping.findMany).not.toHaveBeenCalled();
  });
});
