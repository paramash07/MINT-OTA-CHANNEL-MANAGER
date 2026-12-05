import { Prisma } from '@prisma/client';
import { MAX_RESOLVE_DAYS, OtaMappingResolverService } from './ota-mapping-resolver.service';

const scope = { tenantId: 'tenant-1', propertyId: 'property-1', accountId: 'account-1' };
const d = (s: string) => new Date(`${s}T00:00:00.000Z`);

function rpm(overrides: Record<string, unknown> = {}) {
  return {
    roomTypeId: 'rt-dlx',
    ratePlanId: 'rp-bar',
    externalRatePlanId: 'EXT-BAR',
    status: 'ACTIVE',
    account: { status: 'CONNECTED', propertyMappings: [{ status: 'ACTIVE' }] },
    roomMapping: { externalRoomId: 'EXT-DLX', status: 'ACTIVE' },
    roomType: { isActive: true },
    ratePlan: { isActive: true, roomTypeId: null as string | null },
    ...overrides,
  };
}

function setup(
  opts: {
    account?: Record<string, unknown> | null;
    roomTypes?: { id: string; isActive: boolean }[];
    roomMappings?: { roomTypeId: string; externalRoomId: string; status: string }[];
    ratePlanMappings?: ReturnType<typeof rpm>[];
    inventoryDays?: Record<string, unknown>[];
    rateDays?: Record<string, unknown>[];
  } = {},
) {
  const prisma = {
    otaChannelAccount: {
      findFirst: jest.fn().mockResolvedValue(
        opts.account === undefined
          ? {
              status: 'CONNECTED',
              tenant: { status: 'ACTIVE' },
              property: { isActive: true },
              provider: { code: 'BOOKING_COM' },
              propertyMappings: [{ externalPropertyId: 'EXT-PROP', status: 'ACTIVE' }],
            }
          : opts.account && { tenant: { status: 'ACTIVE' }, property: { isActive: true }, ...opts.account },
      ),
    },
    roomType: { findMany: jest.fn().mockResolvedValue(opts.roomTypes ?? []) },
    otaRoomMapping: { findMany: jest.fn().mockResolvedValue(opts.roomMappings ?? []) },
    otaRatePlanMapping: { findMany: jest.fn().mockResolvedValue(opts.ratePlanMappings ?? []) },
    inventoryDay: { findMany: jest.fn().mockResolvedValue(opts.inventoryDays ?? []) },
    rateDay: { findMany: jest.fn().mockResolvedValue(opts.rateDays ?? []) },
  };
  return { prisma, service: new OtaMappingResolverService(prisma as never) };
}

const range = { from: '2027-01-01', to: '2027-01-03' };
const calendar = { source: 'RATE_CALENDAR' } as const;

describe('OtaMappingResolverService.resolveScope', () => {
  it('scopes the account lookup by tenant, property and account', async () => {
    const { prisma, service } = setup();
    const r = await service.resolveScope(scope);
    expect(r).toEqual({ ok: true, scope: { ...scope, providerCode: 'BOOKING_COM', externalPropertyId: 'EXT-PROP' } });
    expect(prisma.otaChannelAccount.findFirst.mock.calls[0][0].where).toEqual({
      id: 'account-1',
      tenantId: 'tenant-1',
      propertyId: 'property-1',
    });
  });

  it('reports missing, disabled and unmapped accounts', async () => {
    expect(await setup({ account: null }).service.resolveScope(scope)).toEqual({ ok: false, blockers: ['ACCOUNT_NOT_FOUND'] });
    expect(
      await setup({ account: { status: 'DISABLED', provider: { code: 'AGODA' }, propertyMappings: [] } }).service.resolveScope(scope),
    ).toEqual({ ok: false, blockers: ['ACCOUNT_NOT_CONNECTED', 'PROPERTY_MAPPING_INACTIVE'] });
    expect(
      await setup({
        account: { status: 'CONNECTED', provider: { code: 'AGODA' }, propertyMappings: [{ externalPropertyId: 'X', status: 'INACTIVE' }] },
      }).service.resolveScope(scope),
    ).toEqual({ ok: false, blockers: ['PROPERTY_MAPPING_INACTIVE'] });
  });

  it('blocks a suspended tenant and an inactive property, allowing TRIAL tenants', async () => {
    const ready = { status: 'CONNECTED', provider: { code: 'AGODA' }, propertyMappings: [{ externalPropertyId: 'X', status: 'ACTIVE' }] };
    expect(await setup({ account: { ...ready, tenant: { status: 'SUSPENDED' } } }).service.resolveScope(scope)).toEqual({
      ok: false,
      blockers: ['TENANT_SUSPENDED'],
    });
    expect(await setup({ account: { ...ready, property: { isActive: false } } }).service.resolveScope(scope)).toEqual({
      ok: false,
      blockers: ['PROPERTY_INACTIVE'],
    });
    expect((await setup({ account: { ...ready, tenant: { status: 'TRIAL' } } }).service.resolveScope(scope)).ok).toBe(true);
  });

  it('refuses to build updates for a suspended tenant without reading inventory or rates', async () => {
    const { prisma, service } = setup({
      account: {
        status: 'CONNECTED',
        tenant: { status: 'SUSPENDED' },
        provider: { code: 'AGODA' },
        propertyMappings: [{ externalPropertyId: 'X', status: 'ACTIVE' }],
      },
      ratePlanMappings: [rpm()],
    });
    await expect(service.buildAvailabilityUpdates(scope, range)).rejects.toMatchObject({ code: 'OTA_SCOPE_TENANT_SUSPENDED' });
    await expect(service.buildRateUpdates(scope, range, calendar)).rejects.toMatchObject({ code: 'OTA_SCOPE_TENANT_SUSPENDED' });
    expect(prisma.inventoryDay.findMany).not.toHaveBeenCalled();
    expect(prisma.rateDay.findMany).not.toHaveBeenCalled();
  });
});

describe('OtaMappingResolverService.buildAvailabilityUpdates', () => {
  it('publishes only ACTIVE mappings on active room types and reports the rest', async () => {
    const { prisma, service } = setup({
      roomTypes: [
        { id: 'rt-dlx', isActive: true },
        { id: 'rt-ste', isActive: true },
        { id: 'rt-std', isActive: true },
        { id: 'rt-bad', isActive: true },
        { id: 'rt-old', isActive: false },
        { id: 'rt-gone', isActive: false },
      ],
      roomMappings: [
        { roomTypeId: 'rt-dlx', externalRoomId: 'EXT-DLX', status: 'ACTIVE' },
        { roomTypeId: 'rt-ste', externalRoomId: 'EXT-STE', status: 'INACTIVE' },
        { roomTypeId: 'rt-bad', externalRoomId: 'EXT-BAD', status: 'INVALID' },
        { roomTypeId: 'rt-old', externalRoomId: 'EXT-OLD', status: 'ACTIVE' },
      ],
      inventoryDays: [
        { roomTypeId: 'rt-dlx', inventoryDate: d('2027-01-01'), availableRooms: 3, stopSell: false, minimumStay: 1, maximumStay: null },
        { roomTypeId: 'rt-dlx', inventoryDate: d('2027-01-02'), availableRooms: 0, stopSell: true, minimumStay: 2, maximumStay: 7 },
      ],
    });
    const r = await service.buildAvailabilityUpdates(scope, range);
    expect(r.updates).toEqual([
      { externalRoomId: 'EXT-DLX', date: '2027-01-01', availableRooms: 3, stopSell: false, minStay: 1, maxStay: null },
      { externalRoomId: 'EXT-DLX', date: '2027-01-02', availableRooms: 0, stopSell: true, minStay: 2, maxStay: 7 },
    ]);
    expect(r.skippedRooms).toEqual([
      { roomTypeId: 'rt-ste', reason: 'ROOM_MAPPING_INACTIVE' },
      { roomTypeId: 'rt-std', reason: 'ROOM_TYPE_UNMAPPED' },
      { roomTypeId: 'rt-bad', reason: 'ROOM_MAPPING_INVALID' },
      { roomTypeId: 'rt-old', reason: 'ROOM_TYPE_INACTIVE' },
    ]);
    const where = prisma.inventoryDay.findMany.mock.calls[0][0].where;
    expect(where).toEqual({
      tenantId: 'tenant-1',
      propertyId: 'property-1',
      roomTypeId: { in: ['rt-dlx'] },
      inventoryDate: { gte: d('2027-01-01'), lte: d('2027-01-03') },
    });
    for (const call of [prisma.roomType.findMany, prisma.otaRoomMapping.findMany]) {
      expect(call.mock.calls[0][0].where).toMatchObject({ tenantId: 'tenant-1', propertyId: 'property-1' });
    }
  });

  it('does not query inventory when nothing is mapped', async () => {
    const { prisma, service } = setup({ roomTypes: [{ id: 'rt-1', isActive: true }] });
    expect((await service.buildAvailabilityUpdates(scope, range)).updates).toEqual([]);
    expect(prisma.inventoryDay.findMany).not.toHaveBeenCalled();
  });

  it('refuses when the account is not ready, without reading inventory', async () => {
    const { prisma, service } = setup({ account: null });
    await expect(service.buildAvailabilityUpdates(scope, range)).rejects.toMatchObject({
      category: 'MAPPING',
      code: 'OTA_SCOPE_ACCOUNT_NOT_FOUND',
    });
    expect(prisma.inventoryDay.findMany).not.toHaveBeenCalled();
  });

  it.each([
    [{ from: '2027-02-30', to: '2027-03-01' }, 'OTA_INVALID_DATE'],
    [{ from: '2027/01/01', to: '2027-01-02' }, 'OTA_INVALID_DATE'],
    [{ from: '2027-01-05', to: '2027-01-01' }, 'OTA_INVALID_RANGE'],
    [{ from: '2027-01-01', to: '2028-01-02' }, 'OTA_RANGE_TOO_LONG'],
  ])('validates the date range %j', async (bad, code) => {
    await expect(setup().service.buildAvailabilityUpdates(scope, bad)).rejects.toMatchObject({ code });
  });

  it(`accepts exactly ${MAX_RESOLVE_DAYS} days`, async () => {
    await expect(setup().service.buildAvailabilityUpdates(scope, { from: '2027-01-01', to: '2028-01-01' })).resolves.toBeDefined();
  });
});

describe('OtaMappingResolverService.buildRateUpdates', () => {
  const dec = (v: string) => new Prisma.Decimal(v);

  it('uses the shared syncReadiness rule and keeps decimal amounts as strings', async () => {
    const { prisma, service } = setup({
      ratePlanMappings: [
        rpm(),
        rpm({ ratePlanId: 'rp-off', status: 'INACTIVE' }),
        rpm({ ratePlanId: 'rp-old', ratePlan: { isActive: false, roomTypeId: null } }),
      ],
      rateDays: [
        { roomTypeId: 'rt-dlx', ratePlanId: 'rp-bar', rateDate: d('2027-01-01'), baseRate: dec('4500'), currency: 'INR', isActive: true },
        { roomTypeId: 'rt-dlx', ratePlanId: 'rp-bar', rateDate: d('2027-01-02'), baseRate: dec('4999.5'), currency: 'INR', isActive: false },
      ],
    });
    const r = await service.buildRateUpdates(scope, range, calendar);
    expect(r.updates).toEqual([
      { externalRoomId: 'EXT-DLX', externalRatePlanId: 'EXT-BAR', date: '2027-01-01', amount: '4500.00', currency: 'INR' },
    ]);
    expect(r.skippedInactiveRateDays).toBe(1);
    expect(r.skippedRatePlans).toEqual([
      { roomTypeId: 'rt-dlx', ratePlanId: 'rp-off', blockers: ['MAPPING_INACTIVE'] },
      { roomTypeId: 'rt-dlx', ratePlanId: 'rp-old', blockers: ['RATE_PLAN_INACTIVE'] },
    ]);
    const where = prisma.rateDay.findMany.mock.calls[0][0].where;
    expect(where).toMatchObject({ tenantId: 'tenant-1', propertyId: 'property-1', OR: [{ roomTypeId: 'rt-dlx', ratePlanId: 'rp-bar' }] });
  });

  it('skips a rate plan that no longer applies to the mapped room type', async () => {
    const { prisma, service } = setup({
      ratePlanMappings: [
        rpm({ ratePlanId: 'rp-dlx-only', ratePlan: { isActive: true, roomTypeId: 'rt-dlx' } }),
        rpm({ ratePlanId: 'rp-moved', ratePlan: { isActive: true, roomTypeId: 'rt-ste' } }),
        rpm({ ratePlanId: 'rp-moved-off', ratePlan: { isActive: false, roomTypeId: 'rt-ste' } }),
      ],
    });
    const r = await service.buildRateUpdates(scope, range, calendar);
    expect(r.skippedRatePlans).toEqual([
      { roomTypeId: 'rt-dlx', ratePlanId: 'rp-moved', blockers: ['RATE_PLAN_NOT_APPLICABLE'] },
      { roomTypeId: 'rt-dlx', ratePlanId: 'rp-moved-off', blockers: ['RATE_PLAN_INACTIVE', 'RATE_PLAN_NOT_APPLICABLE'] },
    ]);
    expect(prisma.rateDay.findMany.mock.calls[0][0].where.OR).toEqual([{ roomTypeId: 'rt-dlx', ratePlanId: 'rp-dlx-only' }]);
  });

  it('enforces the pricing approval gate before reading anything', async () => {
    const { prisma, service } = setup({ ratePlanMappings: [rpm()] });
    for (const intent of [
      undefined,
      { source: 'PRICING_RECOMMENDATION', recommendationId: 'rec-1', approvalStatus: 'PENDING' },
      { source: 'PRICING_RECOMMENDATION', recommendationId: 'rec-1', approvalStatus: 'REJECTED' },
      { source: 'PRICING_RECOMMENDATION', recommendationId: ' ', approvalStatus: 'APPROVED' },
      { source: 'SOMETHING_ELSE' },
    ]) {
      await expect(service.buildRateUpdates(scope, range, intent as never)).rejects.toMatchObject({ category: 'VALIDATION' });
    }
    expect(prisma.otaChannelAccount.findFirst).not.toHaveBeenCalled();
    expect(prisma.rateDay.findMany).not.toHaveBeenCalled();

    await expect(
      service.buildRateUpdates(scope, range, {
        source: 'PRICING_RECOMMENDATION',
        recommendationId: 'rec-1',
        approvalStatus: 'APPROVED',
      }),
    ).resolves.toBeDefined();
  });
});
