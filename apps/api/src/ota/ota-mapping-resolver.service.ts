import { Injectable } from '@nestjs/common';
import { OtaProviderCode } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AvailabilityUpdate, LocalDate, RateUpdate } from './adapters/core/normalized-types';
import { OtaAdapterError } from './adapters/core/ota-adapter-error';
import { OtaAccountScope } from './ota-credential-access.service';
import { assertRatePushAllowed, RatePushIntent } from './rate-push-intent';
import { computeSyncReadiness, SyncReadinessBlocker } from './sync-readiness';

// Read-only translation of MINT records into provider-independent updates (Phase 8E).
//
// Only ACTIVE mappings on active records are used. Anything unmapped or not ready is
// skipped and reported, rather than failing the whole property
// (docs/OTA_INTEGRATION_ARCHITECTURE.md §4). Every query is scoped by tenant and
// property; the account must belong to both.

export const MAX_RESOLVE_DAYS = 366;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export type ScopeBlocker =
  | 'ACCOUNT_NOT_FOUND'
  | 'TENANT_SUSPENDED'
  | 'PROPERTY_INACTIVE'
  | 'ACCOUNT_NOT_CONNECTED'
  | 'PROPERTY_MAPPING_INACTIVE';

export interface ResolvedScope extends OtaAccountScope {
  providerCode: OtaProviderCode;
  externalPropertyId: string;
}

export type ScopeResolution = { ok: true; scope: ResolvedScope } | { ok: false; blockers: ScopeBlocker[] };

export interface RoomTarget {
  roomTypeId: string;
  externalRoomId: string;
}

export type RoomSkipReason = 'ROOM_TYPE_UNMAPPED' | 'ROOM_MAPPING_INACTIVE' | 'ROOM_MAPPING_INVALID' | 'ROOM_TYPE_INACTIVE';

export interface RatePlanTarget {
  roomTypeId: string;
  ratePlanId: string;
  externalRoomId: string;
  externalRatePlanId: string;
}

export interface RoomTargets {
  targets: RoomTarget[];
  skipped: { roomTypeId: string; reason: RoomSkipReason }[];
}

/**
 * Shared `syncReadiness` blockers plus a resolver-only check: a rate plan whose
 * `roomTypeId` was changed after mapping no longer applies to the mapped room type.
 * Kept out of `SyncReadinessBlocker` so the Phase 8C.3 API response is unchanged.
 */
export type RatePlanSkipBlocker = SyncReadinessBlocker | 'RATE_PLAN_NOT_APPLICABLE';

export interface RatePlanTargets {
  targets: RatePlanTarget[];
  skipped: { roomTypeId: string; ratePlanId: string; blockers: RatePlanSkipBlocker[] }[];
}

export interface DateRange {
  from: LocalDate;
  to: LocalDate;
}

export interface AvailabilityResolution {
  scope: ResolvedScope;
  updates: AvailabilityUpdate[];
  skippedRooms: RoomTargets['skipped'];
}

export interface RateResolution {
  scope: ResolvedScope;
  updates: RateUpdate[];
  skippedRatePlans: RatePlanTargets['skipped'];
  /** Rate days in range that are marked inactive and therefore not sent. */
  skippedInactiveRateDays: number;
}

function toDate(value: LocalDate): Date {
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (!DATE_PATTERN.test(value) || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw new OtaAdapterError('VALIDATION', 'Dates must be valid YYYY-MM-DD values', { code: 'OTA_INVALID_DATE' });
  }
  return parsed;
}

function toLocalDate(value: Date): LocalDate {
  return value.toISOString().slice(0, 10);
}

function parseRange(range: DateRange): { from: Date; to: Date } {
  const from = toDate(range.from);
  const to = toDate(range.to);
  const days = (to.getTime() - from.getTime()) / 86_400_000 + 1;
  if (days < 1) {
    throw new OtaAdapterError('VALIDATION', 'The date range end is before its start', { code: 'OTA_INVALID_RANGE' });
  }
  if (days > MAX_RESOLVE_DAYS) {
    throw new OtaAdapterError('VALIDATION', `The date range may cover at most ${MAX_RESOLVE_DAYS} days`, {
      code: 'OTA_RANGE_TOO_LONG',
    });
  }
  return { from, to };
}

@Injectable()
export class OtaMappingResolverService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Account + property mapping. Requires a non-suspended tenant, an active property,
   * an enabled account and an ACTIVE property mapping. Re-read on every call.
   */
  async resolveScope(scope: OtaAccountScope): Promise<ScopeResolution> {
    const account = await this.prisma.otaChannelAccount.findFirst({
      where: { id: scope.accountId, tenantId: scope.tenantId, propertyId: scope.propertyId },
      select: {
        status: true,
        tenant: { select: { status: true } },
        property: { select: { isActive: true } },
        provider: { select: { code: true } },
        propertyMappings: {
          where: { tenantId: scope.tenantId, propertyId: scope.propertyId },
          select: { externalPropertyId: true, status: true },
        },
      },
    });
    if (!account) return { ok: false, blockers: ['ACCOUNT_NOT_FOUND'] };

    const blockers: ScopeBlocker[] = [];
    if (account.tenant.status === 'SUSPENDED') blockers.push('TENANT_SUSPENDED');
    if (!account.property.isActive) blockers.push('PROPERTY_INACTIVE');
    if (account.status !== 'CONNECTED') blockers.push('ACCOUNT_NOT_CONNECTED');
    const propertyMapping = account.propertyMappings[0];
    if (propertyMapping?.status !== 'ACTIVE') blockers.push('PROPERTY_MAPPING_INACTIVE');
    if (blockers.length > 0 || !propertyMapping) return { ok: false, blockers };

    return {
      ok: true,
      scope: { ...scope, providerCode: account.provider.code, externalPropertyId: propertyMapping.externalPropertyId },
    };
  }

  /** Room types of the property and whether each can be published on this account. */
  async resolveRoomTargets(scope: ResolvedScope): Promise<RoomTargets> {
    const [roomTypes, mappings] = await Promise.all([
      this.prisma.roomType.findMany({
        where: { tenantId: scope.tenantId, propertyId: scope.propertyId },
        select: { id: true, isActive: true },
        orderBy: { code: 'asc' },
      }),
      this.prisma.otaRoomMapping.findMany({
        where: { tenantId: scope.tenantId, propertyId: scope.propertyId, accountId: scope.accountId },
        select: { roomTypeId: true, externalRoomId: true, status: true },
      }),
    ]);
    const byRoomType = new Map(mappings.map((m) => [m.roomTypeId, m]));

    const result: RoomTargets = { targets: [], skipped: [] };
    for (const roomType of roomTypes) {
      const mapping = byRoomType.get(roomType.id);
      if (!roomType.isActive) {
        // Inactive room types are only reported when they still carry a mapping.
        if (mapping) result.skipped.push({ roomTypeId: roomType.id, reason: 'ROOM_TYPE_INACTIVE' });
        continue;
      }
      if (!mapping) result.skipped.push({ roomTypeId: roomType.id, reason: 'ROOM_TYPE_UNMAPPED' });
      else if (mapping.status === 'INVALID') result.skipped.push({ roomTypeId: roomType.id, reason: 'ROOM_MAPPING_INVALID' });
      else if (mapping.status !== 'ACTIVE') result.skipped.push({ roomTypeId: roomType.id, reason: 'ROOM_MAPPING_INACTIVE' });
      else result.targets.push({ roomTypeId: roomType.id, externalRoomId: mapping.externalRoomId });
    }
    return result;
  }

  /** Rate-plan mappings on this account, split by the shared syncReadiness rule. */
  async resolveRatePlanTargets(scope: ResolvedScope): Promise<RatePlanTargets> {
    const mappings = await this.prisma.otaRatePlanMapping.findMany({
      where: { tenantId: scope.tenantId, propertyId: scope.propertyId, accountId: scope.accountId },
      select: {
        roomTypeId: true,
        ratePlanId: true,
        externalRatePlanId: true,
        status: true,
        account: {
          select: {
            status: true,
            propertyMappings: { where: { propertyId: scope.propertyId }, select: { status: true } },
          },
        },
        roomMapping: { select: { externalRoomId: true, status: true } },
        roomType: { select: { isActive: true } },
        ratePlan: { select: { isActive: true, roomTypeId: true } },
      },
      orderBy: [{ roomTypeId: 'asc' }, { ratePlanId: 'asc' }],
    });

    const result: RatePlanTargets = { targets: [], skipped: [] };
    for (const m of mappings) {
      const readiness = computeSyncReadiness({
        mappingStatus: m.status,
        accountStatus: m.account.status,
        propertyMappingStatus: m.account.propertyMappings[0]?.status,
        roomMappingStatus: m.roomMapping.status,
        roomTypeActive: m.roomType.isActive,
        ratePlanActive: m.ratePlan.isActive,
      });
      const blockers: RatePlanSkipBlocker[] = [...readiness.blockers];
      // A null roomTypeId applies to every room type of the property.
      if (m.ratePlan.roomTypeId !== null && m.ratePlan.roomTypeId !== m.roomTypeId) {
        blockers.push('RATE_PLAN_NOT_APPLICABLE');
      }
      if (blockers.length === 0) {
        result.targets.push({
          roomTypeId: m.roomTypeId,
          ratePlanId: m.ratePlanId,
          externalRoomId: m.roomMapping.externalRoomId,
          externalRatePlanId: m.externalRatePlanId,
        });
      } else {
        result.skipped.push({ roomTypeId: m.roomTypeId, ratePlanId: m.ratePlanId, blockers });
      }
    }
    return result;
  }

  /** Full-state availability for every published room type on the account. */
  async buildAvailabilityUpdates(scope: OtaAccountScope, range: DateRange): Promise<AvailabilityResolution> {
    const { from, to } = parseRange(range);
    const resolved = await this.requireScope(scope);
    const rooms = await this.resolveRoomTargets(resolved);
    const externalByRoomType = new Map(rooms.targets.map((t) => [t.roomTypeId, t.externalRoomId]));

    const days =
      externalByRoomType.size === 0
        ? []
        : await this.prisma.inventoryDay.findMany({
            where: {
              tenantId: resolved.tenantId,
              propertyId: resolved.propertyId,
              roomTypeId: { in: [...externalByRoomType.keys()] },
              inventoryDate: { gte: from, lte: to },
            },
            select: {
              roomTypeId: true,
              inventoryDate: true,
              availableRooms: true,
              stopSell: true,
              minimumStay: true,
              maximumStay: true,
            },
            orderBy: [{ roomTypeId: 'asc' }, { inventoryDate: 'asc' }],
          });

    return {
      scope: resolved,
      skippedRooms: rooms.skipped,
      updates: days.map((d) => ({
        externalRoomId: externalByRoomType.get(d.roomTypeId)!,
        date: toLocalDate(d.inventoryDate),
        availableRooms: d.availableRooms,
        stopSell: d.stopSell,
        minStay: d.minimumStay,
        maxStay: d.maximumStay,
      })),
    };
  }

  /** Full-state rates for every ready rate-plan mapping. Enforces the pricing approval gate. */
  async buildRateUpdates(scope: OtaAccountScope, range: DateRange, intent: RatePushIntent): Promise<RateResolution> {
    assertRatePushAllowed(intent);
    const { from, to } = parseRange(range);
    const resolved = await this.requireScope(scope);
    const plans = await this.resolveRatePlanTargets(resolved);
    const targetByPair = new Map(plans.targets.map((t) => [`${t.roomTypeId}:${t.ratePlanId}`, t]));

    const days =
      plans.targets.length === 0
        ? []
        : await this.prisma.rateDay.findMany({
            where: {
              tenantId: resolved.tenantId,
              propertyId: resolved.propertyId,
              OR: plans.targets.map((t) => ({ roomTypeId: t.roomTypeId, ratePlanId: t.ratePlanId })),
              rateDate: { gte: from, lte: to },
            },
            select: { roomTypeId: true, ratePlanId: true, rateDate: true, baseRate: true, currency: true, isActive: true },
            orderBy: [{ roomTypeId: 'asc' }, { ratePlanId: 'asc' }, { rateDate: 'asc' }],
          });

    const updates: RateUpdate[] = [];
    let skippedInactiveRateDays = 0;
    for (const d of days) {
      const target = targetByPair.get(`${d.roomTypeId}:${d.ratePlanId}`);
      if (!target) continue;
      if (!d.isActive) {
        skippedInactiveRateDays += 1;
        continue;
      }
      updates.push({
        externalRoomId: target.externalRoomId,
        externalRatePlanId: target.externalRatePlanId,
        date: toLocalDate(d.rateDate),
        amount: d.baseRate.toFixed(2),
        currency: d.currency,
      });
    }
    return { scope: resolved, updates, skippedRatePlans: plans.skipped, skippedInactiveRateDays };
  }

  private async requireScope(scope: OtaAccountScope): Promise<ResolvedScope> {
    const resolution = await this.resolveScope(scope);
    if (!resolution.ok) {
      throw new OtaAdapterError('MAPPING', `OTA account is not ready: ${resolution.blockers.join(', ')}`, {
        code: `OTA_SCOPE_${resolution.blockers[0]}`,
      });
    }
    return resolution.scope;
  }
}
