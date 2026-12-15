import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { OtaRoomMappingsService } from './ota-room-mappings.service';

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
    id: 'room-mapping-1',
    tenantId: 'tenant-1',
    accountId: 'account-1',
    propertyId: 'property-1',
    roomTypeId: 'room-type-1',
    externalRoomId: 'ext-room-1',
    externalRoomName: 'Deluxe',
    status: 'ACTIVE',
    createdAt: new Date('2026-12-04T00:00:00Z'),
    updatedAt: new Date('2026-12-04T00:00:00Z'),
    account: {
      id: 'account-1',
      status: 'DISCONNECTED',
      provider: { id: 'provider-1', code: 'BOOKING_COM', name: 'Booking.com' },
    },
    roomType: { id: 'room-type-1', code: 'DLX', name: 'Deluxe', isActive: true },
    ...overrides,
  };
}

function setup(
  options: {
    existing?: ReturnType<typeof mapping> | null;
    externalTaken?: boolean;
    roomType?: { id: string; code: string; isActive: boolean } | null;
    propertyMappingStatus?: string | null;
    accountFound?: boolean;
  } = {},
) {
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([{ id: 'account-1' }]),
    otaRoomMapping: {
      findUnique: jest.fn().mockResolvedValue(options.existing ?? null),
      findFirst: jest
        .fn()
        .mockResolvedValue(options.externalTaken ? { id: 'other' } : null),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => mapping(data)),
      update: jest.fn(async ({ data }: { data: Record<string, unknown> }) =>
        mapping({ ...(options.existing ?? {}), ...data }),
      ),
    },
    otaPropertyMapping: {
      findUnique: jest.fn().mockResolvedValue(
        options.propertyMappingStatus === null
          ? null
          : { status: options.propertyMappingStatus ?? 'ACTIVE' },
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
    roomType: {
      findFirst: jest.fn().mockResolvedValue(
        options.roomType === undefined
          ? { id: 'room-type-1', code: 'DLX', isActive: true }
          : options.roomType,
      ),
    },
    otaRoomMapping: {
      findFirst: jest.fn().mockResolvedValue(options.existing ?? null),
      findMany: jest.fn().mockResolvedValue([]),
    },
    $transaction: jest.fn(async (callback: (client: unknown) => unknown) => callback(tx)),
  };
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const service = new OtaRoomMappingsService(prisma as never, audit as never);
  return { service, prisma, tx, audit };
}

const upsert = (
  service: OtaRoomMappingsService,
  dto: { externalRoomId: string; externalRoomName?: string },
  who = tenant,
) => service.upsertMapping(who, 'property-1', 'account-1', 'room-type-1', dto, '127.0.0.1');

describe('OtaRoomMappingsService', () => {
  it('creates an ACTIVE mapping with trimmed values and audits it', async () => {
    const { service, tx, audit } = setup();

    const result = await upsert(service, {
      externalRoomId: '  ext-room-1  ',
      externalRoomName: '  ',
    });

    expect(tx.otaRoomMapping.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          tenantId: 'tenant-1',
          propertyId: 'property-1',
          accountId: 'account-1',
          roomTypeId: 'room-type-1',
          externalRoomId: 'ext-room-1',
          externalRoomName: null,
          status: 'ACTIVE',
        }),
      }),
    );
    expect(result).not.toHaveProperty('account');
    expect(JSON.stringify(result)).not.toMatch(/encrypted|credential|nonce|authTag/i);
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'OTA_ROOM_MAPPING_CREATED',
        resourceType: 'OtaRoomMapping',
        metadata: expect.objectContaining({ roomTypeCode: 'DLX', status: 'ACTIVE' }),
      }),
    );
  });

  it('requires an ACTIVE property mapping before creating a room mapping', async () => {
    for (const propertyMappingStatus of [null, 'INACTIVE']) {
      const { service, tx } = setup({ propertyMappingStatus });
      await expect(upsert(service, { externalRoomId: 'ext-room-1' })).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(tx.otaRoomMapping.create).not.toHaveBeenCalled();
    }
  });

  it('rejects mapping an inactive room type', async () => {
    const { service, tx } = setup({
      roomType: { id: 'room-type-1', code: 'DLX', isActive: false },
    });

    await expect(upsert(service, { externalRoomId: 'ext-room-1' })).rejects.toThrow(
      /Inactive room types/,
    );
    expect(tx.otaRoomMapping.create).not.toHaveBeenCalled();
  });

  it('rejects room types outside the tenant/property with 404', async () => {
    const { service, prisma } = setup({ roomType: null });

    await expect(upsert(service, { externalRoomId: 'ext-room-1' })).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(prisma.roomType.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'room-type-1', tenantId: 'tenant-1', propertyId: 'property-1' },
      }),
    );
  });

  it('rejects an external room ID used by another room type on the account', async () => {
    const { service, tx, audit } = setup({ externalTaken: true });

    await expect(upsert(service, { externalRoomId: 'ext-room-1' })).rejects.toThrow(
      /already used by another room mapping/,
    );
    expect(tx.otaRoomMapping.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          tenantId: 'tenant-1',
          accountId: 'account-1',
          externalRoomId: 'ext-room-1',
          roomTypeId: { not: 'room-type-1' },
        }),
      }),
    );
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('maps unique-constraint races to 409 with a specific message', async () => {
    for (const [target, message] of [
      [['tenantId', 'accountId', 'externalRoomId'], /external room ID/],
      [['tenantId', 'accountId', 'roomTypeId'], /already exists for this room type/],
    ] as const) {
      const { service, tx } = setup();
      tx.otaRoomMapping.create.mockRejectedValueOnce(
        new Prisma.PrismaClientKnownRequestError('duplicate', {
          code: 'P2002',
          clientVersion: 'test',
          meta: { target },
        }),
      );
      await expect(upsert(service, { externalRoomId: 'ext-room-1' })).rejects.toThrow(message);
    }
  });

  it('updates an inactive mapping without reactivating it or requiring a property mapping', async () => {
    const existing = mapping({ status: 'INACTIVE' });
    const { service, tx, audit } = setup({ existing, propertyMappingStatus: null });

    const result = await upsert(service, { externalRoomId: 'ext-room-2' });

    expect(tx.otaPropertyMapping.findUnique).not.toHaveBeenCalled();
    expect(tx.otaRoomMapping.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { externalRoomId: 'ext-room-2', externalRoomName: null },
      }),
    );
    expect(result.status).toBe('INACTIVE');
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'OTA_ROOM_MAPPING_UPDATED',
        metadata: expect.objectContaining({
          previousExternalRoomId: 'ext-room-1',
          status: 'INACTIVE',
        }),
      }),
    );
  });

  it('treats an unchanged upsert as a no-op without an audit entry', async () => {
    const { service, tx, audit } = setup({ existing: mapping() });

    await upsert(service, { externalRoomId: 'ext-room-1', externalRoomName: 'Deluxe' });

    expect(tx.otaRoomMapping.update).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('deactivates and audits the status change', async () => {
    const { service, audit } = setup({ existing: mapping() });

    const result = await service.setStatus(
      tenant,
      'property-1',
      'account-1',
      'room-type-1',
      'INACTIVE',
    );

    expect(result.status).toBe('INACTIVE');
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'OTA_ROOM_MAPPING_DEACTIVATED',
        metadata: expect.objectContaining({ previousStatus: 'ACTIVE', status: 'INACTIVE' }),
      }),
    );
  });

  it('requires an active room type and property mapping to reactivate', async () => {
    const inactiveRoomType = setup({
      existing: mapping({
        status: 'INACTIVE',
        roomType: { id: 'room-type-1', code: 'DLX', name: 'Deluxe', isActive: false },
      }),
    });
    await expect(
      inactiveRoomType.service.setStatus(tenant, 'property-1', 'account-1', 'room-type-1', 'ACTIVE'),
    ).rejects.toBeInstanceOf(ConflictException);

    const noPropertyMapping = setup({
      existing: mapping({ status: 'INACTIVE' }),
      propertyMappingStatus: 'INACTIVE',
    });
    await expect(
      noPropertyMapping.service.setStatus(tenant, 'property-1', 'account-1', 'room-type-1', 'ACTIVE'),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(noPropertyMapping.tx.otaRoomMapping.update).not.toHaveBeenCalled();
  });

  it('does not audit a status change that is already in effect', async () => {
    const { service, tx, audit } = setup({ existing: mapping() });

    await service.setStatus(tenant, 'property-1', 'account-1', 'room-type-1', 'ACTIVE');

    expect(tx.otaRoomMapping.update).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('returns 404 when changing the status of a missing mapping', async () => {
    const { service } = setup({ existing: null });

    await expect(
      service.setStatus(tenant, 'property-1', 'account-1', 'room-type-1', 'INACTIVE'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('scopes account lookups to the tenant and property', async () => {
    const { service, prisma } = setup({ accountFound: false });

    await expect(
      service.getMapping(tenant, 'property-1', 'account-1', 'room-type-1'),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.otaChannelAccount.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'account-1', tenantId: 'tenant-1', propertyId: 'property-1' },
      }),
    );
  });

  it('forbids writes without OTA_MAPPINGS_WRITE and reads of unassigned properties', async () => {
    const { service, prisma } = setup();
    const viewer = {
      tenantId: 'tenant-1',
      userId: 'user-3',
      role: 'VIEWER',
      propertyIds: ['property-1'],
    } as never;
    await expect(
      upsert(service, { externalRoomId: 'ext-room-1' }, viewer),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.$transaction).not.toHaveBeenCalled();

    const manager = {
      tenantId: 'tenant-1',
      userId: 'user-2',
      role: 'PROPERTY_MANAGER',
      propertyIds: ['property-2'],
    } as never;
    await expect(
      service.listForProperty(manager, 'property-1', {}),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.otaRoomMapping.findMany).not.toHaveBeenCalled();
  });
});
