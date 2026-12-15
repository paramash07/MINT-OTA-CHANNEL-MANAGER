import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { OtaRatePlanMappingsService } from './ota-rate-plan-mappings.service';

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

type Overrides = Record<string, unknown>;

function mapping(overrides: Overrides = {}) {
  return {
    id: 'rate-mapping-1',
    tenantId: 'tenant-1',
    accountId: 'account-1',
    propertyId: 'property-1',
    roomTypeId: 'room-type-1',
    ratePlanId: 'rate-plan-1',
    externalRatePlanId: 'ext-rate-1',
    externalRatePlanName: 'Standard',
    status: 'ACTIVE',
    createdAt: new Date('2026-12-04T00:00:00Z'),
    updatedAt: new Date('2026-12-04T00:00:00Z'),
    account: {
      id: 'account-1',
      status: 'DISCONNECTED',
      provider: { id: 'provider-1', code: 'BOOKING_COM', name: 'Booking.com' },
      propertyMappings: [{ status: 'ACTIVE' }],
    },
    roomType: { id: 'room-type-1', code: 'DLX', name: 'Deluxe', isActive: true },
    ratePlan: {
      id: 'rate-plan-1',
      code: 'BAR',
      name: 'Best Available',
      roomTypeId: null,
      mealPlan: 'ROOM_ONLY',
      isRefundable: true,
      isActive: true,
    },
    roomMapping: {
      id: 'room-mapping-1',
      externalRoomId: 'ext-room-1',
      externalRoomName: 'Deluxe',
      status: 'ACTIVE',
    },
    ...overrides,
  };
}

function setup(
  options: {
    existing?: ReturnType<typeof mapping> | null;
    externalTaken?: boolean;
    roomType?: { id: string; code: string; isActive: boolean } | null;
    ratePlan?: { id: string; code: string; roomTypeId: string | null; isActive: boolean } | null;
    propertyMappingStatus?: string | null;
    roomMappingStatus?: string | null;
    accountFound?: boolean;
  } = {},
) {
  const statusRow = (status: string | null | undefined) =>
    status === null ? null : { status: status ?? 'ACTIVE' };
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([{ id: 'account-1' }]),
    otaRatePlanMapping: {
      findUnique: jest.fn().mockResolvedValue(options.existing ?? null),
      findFirst: jest
        .fn()
        .mockResolvedValue(options.externalTaken ? { id: 'other' } : null),
      create: jest.fn(async ({ data }: { data: Overrides }) => mapping(data)),
      update: jest.fn(async ({ data }: { data: Overrides }) =>
        mapping({ ...(options.existing ?? {}), ...data }),
      ),
    },
    otaPropertyMapping: {
      findUnique: jest.fn().mockResolvedValue(statusRow(options.propertyMappingStatus)),
    },
    otaRoomMapping: {
      findUnique: jest.fn().mockResolvedValue(statusRow(options.roomMappingStatus)),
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
    ratePlan: {
      findFirst: jest.fn().mockResolvedValue(
        options.ratePlan === undefined
          ? { id: 'rate-plan-1', code: 'BAR', roomTypeId: null, isActive: true }
          : options.ratePlan,
      ),
    },
    otaRatePlanMapping: {
      findFirst: jest.fn().mockResolvedValue(options.existing ?? null),
      findMany: jest.fn().mockResolvedValue([]),
    },
    $transaction: jest.fn(async (callback: (client: unknown) => unknown) => callback(tx)),
  };
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const service = new OtaRatePlanMappingsService(prisma as never, audit as never);
  return { service, prisma, tx, audit };
}

const upsert = (
  service: OtaRatePlanMappingsService,
  dto: { externalRatePlanId: string; externalRatePlanName?: string },
  who = tenant,
) =>
  service.upsertMapping(
    who,
    'property-1',
    'account-1',
    'room-type-1',
    'rate-plan-1',
    dto,
    '127.0.0.1',
  );

const setStatus = (service: OtaRatePlanMappingsService, status: 'ACTIVE' | 'INACTIVE') =>
  service.setStatus(tenant, 'property-1', 'account-1', 'room-type-1', 'rate-plan-1', status);

describe('OtaRatePlanMappingsService', () => {
  it('creates an ACTIVE mapping with trimmed values, readiness and a safe audit entry', async () => {
    const { service, tx, audit } = setup();

    const result = await upsert(service, {
      externalRatePlanId: '  ext-rate-1  ',
      externalRatePlanName: '  ',
    });

    expect(tx.otaRatePlanMapping.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          tenantId: 'tenant-1',
          propertyId: 'property-1',
          accountId: 'account-1',
          roomTypeId: 'room-type-1',
          ratePlanId: 'rate-plan-1',
          externalRatePlanId: 'ext-rate-1',
          externalRatePlanName: null,
          status: 'ACTIVE',
        }),
      }),
    );
    expect(result.syncReadiness).toEqual({ ready: false, blockers: ['ACCOUNT_NOT_CONNECTED'] });
    expect(result).not.toHaveProperty('account');
    expect(JSON.stringify(result)).not.toMatch(/encrypted|credential|nonce|authTag/i);
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'OTA_RATE_PLAN_MAPPING_CREATED',
        resourceType: 'OtaRatePlanMapping',
        metadata: expect.objectContaining({
          roomTypeCode: 'DLX',
          ratePlanCode: 'BAR',
          externalRoomId: 'ext-room-1',
          externalRatePlanId: 'ext-rate-1',
          status: 'ACTIVE',
        }),
      }),
    );
  });

  it('reports every sync-readiness blocker and ready when nothing blocks', async () => {
    const blocked = mapping({
      status: 'INACTIVE',
      account: {
        id: 'account-1',
        status: 'DISABLED',
        provider: { id: 'provider-1', code: 'BOOKING_COM', name: 'Booking.com' },
        propertyMappings: [{ status: 'INACTIVE' }],
      },
      roomType: { id: 'room-type-1', code: 'DLX', name: 'Deluxe', isActive: false },
      ratePlan: { ...mapping().ratePlan, isActive: false },
      roomMapping: { ...mapping().roomMapping, status: 'INACTIVE' },
    });
    const { service } = setup({ existing: blocked });
    const result = await service.getMapping(
      tenant,
      'property-1',
      'account-1',
      'room-type-1',
      'rate-plan-1',
    );
    expect(result.syncReadiness).toEqual({
      ready: false,
      blockers: [
        'MAPPING_INACTIVE',
        'ACCOUNT_NOT_CONNECTED',
        'PROPERTY_MAPPING_INACTIVE',
        'ROOM_MAPPING_INACTIVE',
        'ROOM_TYPE_INACTIVE',
        'RATE_PLAN_INACTIVE',
      ],
    });

    const ready = setup({
      existing: mapping({ account: { ...mapping().account, status: 'CONNECTED' } }),
    });
    const readyResult = await ready.service.getMapping(
      tenant,
      'property-1',
      'account-1',
      'room-type-1',
      'rate-plan-1',
    );
    expect(readyResult.syncReadiness).toEqual({ ready: true, blockers: [] });
  });

  it('reports MAPPING_INVALID (not MAPPING_INACTIVE) for INVALID mappings', async () => {
    const { service } = setup({
      existing: mapping({
        status: 'INVALID',
        account: { ...mapping().account, status: 'CONNECTED' },
      }),
    });
    const result = await service.getMapping(
      tenant,
      'property-1',
      'account-1',
      'room-type-1',
      'rate-plan-1',
    );
    expect(result.status).toBe('INVALID');
    expect(result.syncReadiness).toEqual({ ready: false, blockers: ['MAPPING_INVALID'] });
  });

  it('filters the property mapping used for syncReadiness by the path property', async () => {
    const { service, prisma } = setup({ existing: mapping() });
    await service.getMapping(tenant, 'property-1', 'account-1', 'room-type-1', 'rate-plan-1');

    expect(prisma.otaRatePlanMapping.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        include: expect.objectContaining({
          account: expect.objectContaining({
            select: expect.objectContaining({
              propertyMappings: { where: { propertyId: 'property-1' }, select: { status: true } },
            }),
          }),
        }),
      }),
    );
  });

  it('enforces rate-plan applicability, allowing rate plans without a room type', async () => {
    const bound = setup({
      ratePlan: { id: 'rate-plan-1', code: 'NRF', roomTypeId: 'room-type-2', isActive: true },
    });
    await expect(upsert(bound.service, { externalRatePlanId: 'x' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(bound.prisma.$transaction).not.toHaveBeenCalled();

    const sameRoom = setup({
      ratePlan: { id: 'rate-plan-1', code: 'NRF', roomTypeId: 'room-type-1', isActive: true },
    });
    await expect(upsert(sameRoom.service, { externalRatePlanId: 'x' })).resolves.toBeDefined();

    const anyRoom = setup();
    await expect(upsert(anyRoom.service, { externalRatePlanId: 'x' })).resolves.toBeDefined();
  });

  it('returns 404 for room types or rate plans outside the tenant/property', async () => {
    for (const options of [{ roomType: null }, { ratePlan: null }]) {
      const { service, prisma } = setup(options);
      await expect(upsert(service, { externalRatePlanId: 'x' })).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(prisma.ratePlan.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'rate-plan-1', tenantId: 'tenant-1', propertyId: 'property-1' },
        }),
      );
    }
  });

  it('requires active room type, rate plan, property mapping and room mapping to create', async () => {
    const cases: Array<[Parameters<typeof setup>[0], RegExp]> = [
      [{ roomType: { id: 'room-type-1', code: 'DLX', isActive: false } }, /Inactive room types/],
      [
        { ratePlan: { id: 'rate-plan-1', code: 'BAR', roomTypeId: null, isActive: false } },
        /Inactive rate plans/,
      ],
      [{ propertyMappingStatus: null }, /ACTIVE property mapping/],
      [{ propertyMappingStatus: 'INACTIVE' }, /ACTIVE property mapping/],
      [{ roomMappingStatus: null }, /ACTIVE room mapping/],
      [{ roomMappingStatus: 'INACTIVE' }, /ACTIVE room mapping/],
    ];
    for (const [options, message] of cases) {
      const { service, tx, audit } = setup(options);
      const attempt = upsert(service, { externalRatePlanId: 'x' });
      await expect(attempt).rejects.toBeInstanceOf(ConflictException);
      await expect(attempt).rejects.toThrow(message);
      expect(tx.otaRatePlanMapping.create).not.toHaveBeenCalled();
      expect(audit.record).not.toHaveBeenCalled();
    }
  });

  it('rejects an external rate plan ID already used on the account', async () => {
    const { service, tx, audit } = setup({ externalTaken: true });

    await expect(upsert(service, { externalRatePlanId: 'ext-rate-1' })).rejects.toThrow(
      /already used by another rate-plan mapping/,
    );
    expect(tx.otaRatePlanMapping.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { tenantId: 'tenant-1', accountId: 'account-1', externalRatePlanId: 'ext-rate-1' },
      }),
    );
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('maps duplicate mappings and foreign-key failures to 409', async () => {
    const cases: Array<[string, Overrides, RegExp]> = [
      ['P2002', { target: ['tenantId', 'accountId', 'externalRatePlanId'] }, /external rate plan ID/],
      ['P2002', { target: ['tenantId', 'accountId', 'roomTypeId', 'ratePlanId'] }, /already exists/],
      ['P2003', {}, /needs a room mapping/],
    ];
    for (const [code, meta, message] of cases) {
      const { service, tx } = setup();
      tx.otaRatePlanMapping.create.mockRejectedValueOnce(
        new Prisma.PrismaClientKnownRequestError('db error', {
          code,
          clientVersion: 'test',
          meta,
        }),
      );
      const attempt = upsert(service, { externalRatePlanId: 'x' });
      await expect(attempt).rejects.toBeInstanceOf(ConflictException);
      await expect(attempt).rejects.toThrow(message);
    }
  });

  it.each([
    ['P2034', undefined], ['P2010', '40P01'], ['P2010', '55P03'], ['P2010', '40001'],
  ])('returns a retryable 503 for database concurrency errors (%s %s)', async (code, sqlState) => {
    const { service, tx, audit } = setup();
    tx.otaRatePlanMapping.create.mockRejectedValueOnce(new Prisma.PrismaClientKnownRequestError('db error', {
      code, clientVersion: 'test', meta: { code: sqlState },
    }));
    await expect(upsert(service, { externalRatePlanId: 'x' })).rejects.toMatchObject({
      response: expect.objectContaining({ statusCode: 503, error: 'OTA_MAPPING_RETRY' }),
    });
    expect(tx.otaRatePlanMapping.create).toHaveBeenCalledTimes(1);
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('propagates unrelated database errors without a retry response', async () => {
    const { service, tx } = setup();
    const failure = new Prisma.PrismaClientKnownRequestError('db error', {
      code: 'P2010', clientVersion: 'test', meta: { code: '22000' },
    });
    tx.otaRatePlanMapping.create.mockRejectedValueOnce(failure);
    await expect(upsert(service, { externalRatePlanId: 'x' })).rejects.toBe(failure);
  });

  it('updates an inactive mapping without reactivating it or re-checking prerequisites', async () => {
    const existing = mapping({ status: 'INACTIVE' });
    const { service, tx, audit } = setup({
      existing,
      propertyMappingStatus: null,
      roomMappingStatus: 'INACTIVE',
    });

    const result = await upsert(service, { externalRatePlanId: 'ext-rate-2' });

    expect(tx.otaPropertyMapping.findUnique).not.toHaveBeenCalled();
    expect(tx.otaRoomMapping.findUnique).not.toHaveBeenCalled();
    expect(tx.otaRatePlanMapping.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: { not: 'rate-mapping-1' } }),
      }),
    );
    expect(tx.otaRatePlanMapping.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { externalRatePlanId: 'ext-rate-2', externalRatePlanName: null },
      }),
    );
    expect(result.status).toBe('INACTIVE');
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'OTA_RATE_PLAN_MAPPING_UPDATED',
        metadata: expect.objectContaining({
          previousExternalRatePlanId: 'ext-rate-1',
          status: 'INACTIVE',
        }),
      }),
    );
  });

  it('treats an unchanged upsert as a no-op without an audit entry', async () => {
    const { service, tx, audit } = setup({ existing: mapping() });

    await upsert(service, { externalRatePlanId: 'ext-rate-1', externalRatePlanName: 'Standard' });

    expect(tx.otaRatePlanMapping.update).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('deactivates and audits the status change', async () => {
    const { service, audit } = setup({ existing: mapping() });

    const result = await setStatus(service, 'INACTIVE');

    expect(result.status).toBe('INACTIVE');
    expect(result.syncReadiness.blockers).toContain('MAPPING_INACTIVE');
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'OTA_RATE_PLAN_MAPPING_DEACTIVATED',
        metadata: expect.objectContaining({ previousStatus: 'ACTIVE', status: 'INACTIVE' }),
      }),
    );
  });

  it('requires all prerequisites to reactivate', async () => {
    const blocked = setup({
      existing: mapping({ status: 'INACTIVE' }),
      roomMappingStatus: 'INACTIVE',
    });
    await expect(setStatus(blocked.service, 'ACTIVE')).rejects.toThrow(/ACTIVE room mapping/);
    expect(blocked.tx.otaRatePlanMapping.update).not.toHaveBeenCalled();

    const inactiveRatePlan = setup({
      existing: mapping({
        status: 'INACTIVE',
        ratePlan: { ...mapping().ratePlan, isActive: false },
      }),
    });
    await expect(setStatus(inactiveRatePlan.service, 'ACTIVE')).rejects.toThrow(
      /Inactive rate plans/,
    );

    const ok = setup({ existing: mapping({ status: 'INACTIVE' }) });
    await expect(setStatus(ok.service, 'ACTIVE')).resolves.toMatchObject({ status: 'ACTIVE' });
    expect(ok.audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'OTA_RATE_PLAN_MAPPING_ACTIVATED' }),
    );
  });

  it('does not audit a status change that is already in effect, and 404s when missing', async () => {
    const same = setup({ existing: mapping() });
    await setStatus(same.service, 'ACTIVE');
    expect(same.tx.otaRatePlanMapping.update).not.toHaveBeenCalled();
    expect(same.audit.record).not.toHaveBeenCalled();

    const missing = setup({ existing: null });
    await expect(setStatus(missing.service, 'INACTIVE')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('scopes account lookups to the tenant and property', async () => {
    const { service, prisma } = setup({ accountFound: false });

    await expect(
      service.getMapping(tenant, 'property-1', 'account-1', 'room-type-1', 'rate-plan-1'),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.otaChannelAccount.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'account-1', tenantId: 'tenant-1', propertyId: 'property-1' },
      }),
    );
  });

  it('checks mapping permissions in the service and property assignment', async () => {
    const { service, prisma } = setup();
    const viewer = {
      tenantId: 'tenant-1',
      userId: 'user-3',
      role: 'VIEWER',
      propertyIds: ['property-1'],
    } as never;
    await expect(upsert(service, { externalRatePlanId: 'x' }, viewer)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(
      service.setStatus(viewer, 'property-1', 'account-1', 'room-type-1', 'rate-plan-1', 'INACTIVE'),
    ).rejects.toBeInstanceOf(ForbiddenException);

    const noMappingRead = {
      tenantId: 'tenant-1',
      userId: 'user-4',
      role: 'MINT_MASTER_ADMIN',
      propertyIds: [],
    } as never;
    await expect(service.listForProperty(noMappingRead, 'property-1', {})).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(prisma.property.findFirst).not.toHaveBeenCalled();

    const manager = {
      tenantId: 'tenant-1',
      userId: 'user-2',
      role: 'PROPERTY_MANAGER',
      propertyIds: ['property-2'],
    } as never;
    await expect(service.listForProperty(manager, 'property-1', {})).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(prisma.otaRatePlanMapping.findMany).not.toHaveBeenCalled();
  });
});
