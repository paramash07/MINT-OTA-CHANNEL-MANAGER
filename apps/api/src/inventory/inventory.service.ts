import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, ReservationAllocationStatus } from '@prisma/client';
import { InventoryDayItem, UserRole } from '@mint/shared';
import { randomUUID } from 'crypto';
import { AuditService } from '../audit/audit.service';
import { TenantContext } from '../auth/types/auth-request.types';
import { PrismaService } from '../prisma/prisma.service';
import {
  AdjustInventoryDto,
  BlockAction,
  BlockRoomsDto,
  BulkInventoryUpdateDto,
  InventoryCalendarQueryDto,
  InventoryHistoryQueryDto,
  StopSellUpdateDto,
  UpsertDailyInventoryDto,
} from './dto/inventory.dto';

interface LockedInventoryRow {
  id: string;
  roomTypeId: string;
  inventoryDate: Date;
  totalRooms: number;
  blockedRooms: number;
  reservedRooms: number;
  availableRooms: number;
  stopSell: boolean;
  minimumStay: number;
  maximumStay: number | null;
  version: number;
}

export interface InventoryStayAllocation {
  tenantId: string;
  propertyId: string;
  roomTypeId: string;
  checkInDate: string;
  checkOutDate: string;
  quantity: number;
}

export interface AggregatedStayPair {
  tenantId: string;
  propertyId: string;
  roomTypeId: string;
  inventoryDate: string;
  quantity: number;
}

@Injectable()
export class InventoryService {
  private readonly maxRangeDays = 90;

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  async getCalendar(
    tenant: TenantContext,
    propertyId: string,
    query: InventoryCalendarQueryDto,
  ): Promise<InventoryDayItem[]> {
    const roomType = await this.assertAccess(tenant, propertyId, query.roomTypeId);
    const dates = this.expandDateRange(query.from, query.to);

    const rows = await this.prisma.inventoryDay.findMany({
      where: {
        tenantId: tenant.tenantId,
        propertyId,
        roomTypeId: roomType.id,
        inventoryDate: {
          gte: this.parseUtcDate(query.from),
          lte: this.parseUtcDate(query.to),
        },
      },
      orderBy: { inventoryDate: 'asc' },
    });

    const byDate = new Map(
      rows.map((r) => [r.inventoryDate.toISOString().slice(0, 10), r]),
    );

    return dates.map((dateStr) => {
      const existing = byDate.get(dateStr);
      if (existing) {
        return {
          id: existing.id,
          tenantId: existing.tenantId,
          propertyId: existing.propertyId,
          roomTypeId: existing.roomTypeId,
          inventoryDate: dateStr,
          totalRooms: existing.totalRooms,
          blockedRooms: existing.blockedRooms,
          reservedRooms: existing.reservedRooms,
          availableRooms: existing.availableRooms,
          stopSell: existing.stopSell,
          minimumStay: existing.minimumStay,
          maximumStay: existing.maximumStay,
          isDefaulted: false,
        };
      }
      return {
        id: null,
        tenantId: tenant.tenantId,
        propertyId,
        roomTypeId: roomType.id,
        inventoryDate: dateStr,
        totalRooms: roomType.totalPhysicalRooms,
        blockedRooms: 0,
        reservedRooms: 0,
        availableRooms: roomType.totalPhysicalRooms,
        stopSell: false,
        minimumStay: 1,
        maximumStay: null,
        isDefaulted: true,
      };
    });
  }

  async upsertDaily(
    tenant: TenantContext,
    propertyId: string,
    dto: UpsertDailyInventoryDto,
    idempotencyKey?: string,
    ipAddress?: string,
  ) {
    return this.bulkUpdate(
      tenant,
      propertyId,
      {
        roomTypeId: dto.roomTypeId,
        fromDate: dto.inventoryDate,
        toDate: dto.inventoryDate,
        totalRooms: dto.totalRooms,
        stopSell: dto.stopSell,
        minimumStay: dto.minimumStay,
        maximumStay: dto.maximumStay,
      },
      idempotencyKey,
      ipAddress,
      'INVENTORY_DAY_UPDATED',
    );
  }

  async bulkUpdate(
    tenant: TenantContext,
    propertyId: string,
    dto: BulkInventoryUpdateDto,
    idempotencyKey?: string,
    ipAddress?: string,
    auditAction = 'INVENTORY_BULK_UPDATED',
  ) {
    const roomType = await this.assertAccess(tenant, propertyId, dto.roomTypeId);
    const dates = this.expandDateRange(dto.fromDate, dto.toDate);

    if (
      dto.minimumStay !== undefined &&
      dto.maximumStay !== undefined &&
      dto.maximumStay !== null &&
      dto.maximumStay < dto.minimumStay
    ) {
      throw new BadRequestException('maximumStay cannot be less than minimumStay');
    }

    const result = await this.executeWithIdempotency(
      tenant.tenantId,
      auditAction,
      idempotencyKey,
      async (tx) => {
        const locked = await this.ensureAndLockRows(tx, tenant.tenantId, propertyId, roomType, dates);
        const updatedItems: InventoryDayItem[] = [];

        for (const row of locked) {
          const nextTotal = dto.totalRooms !== undefined ? dto.totalRooms : row.totalRooms;
          const nextMinStay = dto.minimumStay !== undefined ? dto.minimumStay : row.minimumStay;
          const nextMaxStay =
            dto.maximumStay !== undefined ? dto.maximumStay : row.maximumStay;
          const nextStopSell = dto.stopSell !== undefined ? dto.stopSell : row.stopSell;

          if (nextMaxStay !== null && nextMaxStay < nextMinStay) {
            throw new BadRequestException('maximumStay cannot be less than minimumStay');
          }

          const nextAvailable = nextTotal - row.blockedRooms - row.reservedRooms;
          if (nextTotal < 0 || nextAvailable < 0) {
            throw new ConflictException(
              `Insufficient unallocated rooms on ${row.inventoryDate.toISOString().slice(0, 10)}`,
            );
          }

          const updated = await tx.inventoryDay.update({
            where: { id: row.id },
            data: {
              totalRooms: nextTotal,
              availableRooms: nextAvailable,
              stopSell: nextStopSell,
              minimumStay: nextMinStay,
              maximumStay: nextMaxStay,
              version: { increment: 1 },
            },
          });

          updatedItems.push(this.toItem(updated));
        }

        return { updatedCount: updatedItems.length, items: updatedItems };
      },
    );

    await this.auditService.record({
      tenantId: tenant.tenantId,
      actorUserId: tenant.userId,
      action: auditAction,
      resourceType: 'InventoryDay',
      resourceId: roomType.id,
      metadata: {
        propertyId,
        fromDate: dto.fromDate,
        toDate: dto.toDate,
        totalRooms: dto.totalRooms,
        stopSell: dto.stopSell,
      },
      ipAddress,
    });

    return result;
  }

  async adjustInventory(
    tenant: TenantContext,
    propertyId: string,
    dto: AdjustInventoryDto,
    idempotencyKey?: string,
    ipAddress?: string,
  ) {
    if (dto.delta === 0) {
      throw new BadRequestException('delta must be non-zero');
    }

    const roomType = await this.assertAccess(tenant, propertyId, dto.roomTypeId);
    const dates = this.expandDateRange(dto.fromDate, dto.toDate);

    const result = await this.executeWithIdempotency(
      tenant.tenantId,
      'INVENTORY_ADJUSTED',
      idempotencyKey,
      async (tx) => {
        const locked = await this.ensureAndLockRows(tx, tenant.tenantId, propertyId, roomType, dates);
        const updatedItems: InventoryDayItem[] = [];

        for (const row of locked) {
          const nextTotal = row.totalRooms + dto.delta;
          const nextAvailable = nextTotal - row.blockedRooms - row.reservedRooms;
          if (nextTotal < 0 || nextAvailable < 0) {
            throw new ConflictException(
              `Adjustment would result in negative inventory on ${row.inventoryDate.toISOString().slice(0, 10)}`,
            );
          }

          const updated = await tx.inventoryDay.update({
            where: { id: row.id },
            data: {
              totalRooms: nextTotal,
              availableRooms: nextAvailable,
              version: { increment: 1 },
            },
          });
          updatedItems.push(this.toItem(updated));
        }

        return { updatedCount: updatedItems.length, items: updatedItems };
      },
    );

    await this.auditService.record({
      tenantId: tenant.tenantId,
      actorUserId: tenant.userId,
      action: 'INVENTORY_ADJUSTED',
      resourceType: 'InventoryDay',
      resourceId: roomType.id,
      metadata: {
        propertyId,
        fromDate: dto.fromDate,
        toDate: dto.toDate,
        delta: dto.delta,
      },
      ipAddress,
    });

    return result;
  }

  async blockOrReleaseRooms(
    tenant: TenantContext,
    propertyId: string,
    dto: BlockRoomsDto,
    idempotencyKey?: string,
    ipAddress?: string,
  ) {
    const roomType = await this.assertAccess(tenant, propertyId, dto.roomTypeId);
    const dates = this.expandDateRange(dto.fromDate, dto.toDate);
    const action = dto.action === BlockAction.BLOCK ? 'INVENTORY_BLOCKED' : 'INVENTORY_RELEASED';

    const result = await this.executeWithIdempotency(
      tenant.tenantId,
      action,
      idempotencyKey,
      async (tx) => {
        const locked = await this.ensureAndLockRows(tx, tenant.tenantId, propertyId, roomType, dates);
        const updatedItems: InventoryDayItem[] = [];

        for (const row of locked) {
          const nextBlocked =
            dto.action === BlockAction.BLOCK
              ? row.blockedRooms + dto.rooms
              : row.blockedRooms - dto.rooms;

          if (nextBlocked < 0) {
            throw new ConflictException(
              `Cannot release more rooms than blocked on ${row.inventoryDate.toISOString().slice(0, 10)}`,
            );
          }

          const nextAvailable = row.totalRooms - nextBlocked - row.reservedRooms;
          if (nextAvailable < 0) {
            throw new ConflictException(
              `Insufficient available rooms to block on ${row.inventoryDate.toISOString().slice(0, 10)}`,
            );
          }

          const updated = await tx.inventoryDay.update({
            where: { id: row.id },
            data: {
              blockedRooms: nextBlocked,
              availableRooms: nextAvailable,
              version: { increment: 1 },
            },
          });
          updatedItems.push(this.toItem(updated));
        }

        return { updatedCount: updatedItems.length, items: updatedItems };
      },
    );

      await this.auditService.record({
        tenantId: tenant.tenantId,
        actorUserId: tenant.userId,
        action,
        resourceType: 'InventoryDay',
        resourceId: roomType.id,
        metadata: {
          propertyId,
          fromDate: dto.fromDate,
          toDate: dto.toDate,
          rooms: dto.rooms,
        },
        ipAddress,
      });

      return result;
    }

  /**
   * Atomically allocates inventory for one or more room-type stays inside the caller's Prisma transaction.
   * Uses check-in inclusive, check-out exclusive semantics and deterministic (roomTypeId ASC, inventoryDate ASC) FOR UPDATE locking.
   */
  async allocateInventoryInTx(
    tx: Prisma.TransactionClient,
    allocations: InventoryStayAllocation[],
  ): Promise<void> {
    const pairs = this.prepareStayPairs(allocations);
    const lockedByKey = await this.lockStayRowsInTx(tx, pairs);

    // Validate all pairs before mutating any row
    for (const pair of pairs) {
      const row = lockedByKey.get(`${pair.roomTypeId}:${pair.inventoryDate}`);
      if (!row) {
        throw new NotFoundException(
          `Inventory record missing for roomType ${pair.roomTypeId} on ${pair.inventoryDate}`,
        );
      }
      if (row.availableRooms < pair.quantity) {
        throw new ConflictException(
          `Insufficient available rooms for roomType ${pair.roomTypeId} on ${pair.inventoryDate} (available ${row.availableRooms}, requested ${pair.quantity})`,
        );
      }
    }

    for (const pair of pairs) {
      const row = lockedByKey.get(`${pair.roomTypeId}:${pair.inventoryDate}`)!;
      const nextReserved = row.reservedRooms + pair.quantity;
      const nextAvailable = row.totalRooms - row.blockedRooms - nextReserved;

      if (nextAvailable < 0 || nextAvailable > row.totalRooms) {
        throw new ConflictException(
          `Inventory invariant violation on ${pair.inventoryDate}`,
        );
      }

      await tx.inventoryDay.update({
        where: { id: row.id },
        data: {
          reservedRooms: nextReserved,
          availableRooms: nextAvailable,
          version: { increment: 1 },
        },
      });
    }
  }

  /**
   * Atomically releases reserved inventory for one or more room-type stays inside the caller's Prisma transaction.
   */
  async releaseInventoryInTx(
    tx: Prisma.TransactionClient,
    allocations: InventoryStayAllocation[],
  ): Promise<void> {
    const pairs = this.prepareStayPairs(allocations);
    const lockedByKey = await this.lockStayRowsInTx(tx, pairs);

    // Validate all pairs before mutating any row
    for (const pair of pairs) {
      const row = lockedByKey.get(`${pair.roomTypeId}:${pair.inventoryDate}`);
      if (!row) {
        throw new NotFoundException(
          `Inventory record missing for roomType ${pair.roomTypeId} on ${pair.inventoryDate}`,
        );
      }
      if (row.reservedRooms < pair.quantity) {
        throw new ConflictException(
          `Cannot release ${pair.quantity} rooms for roomType ${pair.roomTypeId} on ${pair.inventoryDate} (only ${row.reservedRooms} reserved)`,
        );
      }
      const nextAvailable = row.availableRooms + pair.quantity;
      const maxSellable = row.totalRooms - row.blockedRooms;
      if (nextAvailable > maxSellable) {
        throw new ConflictException(
          `Release would exceed sellable inventory on ${pair.inventoryDate}`,
        );
      }
    }

    for (const pair of pairs) {
      const row = lockedByKey.get(`${pair.roomTypeId}:${pair.inventoryDate}`)!;
      const nextReserved = row.reservedRooms - pair.quantity;
      const nextAvailable = row.totalRooms - row.blockedRooms - nextReserved;

      await tx.inventoryDay.update({
        where: { id: row.id },
        data: {
          reservedRooms: nextReserved,
          availableRooms: nextAvailable,
          version: { increment: 1 },
        },
      });
    }
  }

  /**
   * Atomically applies the net inventory delta between old and new stay allocations
   * inside the caller's Prisma transaction, avoiding release-then-reallocate gaps.
   */
  async applyReservationNetDeltaInTx(
    tx: Prisma.TransactionClient,
    oldAllocations: InventoryStayAllocation[],
    newAllocations: InventoryStayAllocation[],
  ): Promise<void> {
    const oldPairs = oldAllocations.length > 0 ? this.prepareStayPairs(oldAllocations) : [];
    const newPairs = newAllocations.length > 0 ? this.prepareStayPairs(newAllocations) : [];

    const deltaMap = new Map<
      string,
      {
        tenantId: string;
        propertyId: string;
        roomTypeId: string;
        inventoryDate: string;
        delta: number;
      }
    >();

    for (const p of oldPairs) {
      const key = `${p.tenantId}:${p.propertyId}:${p.roomTypeId}:${p.inventoryDate}`;
      deltaMap.set(key, { ...p, delta: -p.quantity });
    }

    for (const p of newPairs) {
      const key = `${p.tenantId}:${p.propertyId}:${p.roomTypeId}:${p.inventoryDate}`;
      const existing = deltaMap.get(key);
      if (existing) {
        existing.delta += p.quantity;
      } else {
        deltaMap.set(key, { ...p, delta: p.quantity });
      }
    }

    const nonZeroDeltas = Array.from(deltaMap.values())
      .filter((d) => d.delta !== 0)
      .sort((a, b) => {
        const rtCmp = a.roomTypeId.localeCompare(b.roomTypeId);
        if (rtCmp !== 0) return rtCmp;
        return a.inventoryDate.localeCompare(b.inventoryDate);
      });

    if (nonZeroDeltas.length === 0) {
      return;
    }

    const lockedByKey = await this.lockStayRowsInTx(
      tx,
      nonZeroDeltas.map((d) => ({
        tenantId: d.tenantId,
        propertyId: d.propertyId,
        roomTypeId: d.roomTypeId,
        inventoryDate: d.inventoryDate,
        quantity: Math.abs(d.delta),
      })),
    );

    // Validate all non-zero deltas before mutating any row
    for (const item of nonZeroDeltas) {
      const row = lockedByKey.get(`${item.roomTypeId}:${item.inventoryDate}`);
      if (!row) {
        throw new NotFoundException(
          `Inventory record missing for roomType ${item.roomTypeId} on ${item.inventoryDate}`,
        );
      }

      if (item.delta > 0) {
        if (row.availableRooms < item.delta) {
          throw new ConflictException(
            `Insufficient available rooms for roomType ${item.roomTypeId} on ${item.inventoryDate} (available ${row.availableRooms}, additional requested ${item.delta})`,
          );
        }
      } else {
        const releaseQty = Math.abs(item.delta);
        if (row.reservedRooms < releaseQty) {
          throw new ConflictException(
            `Cannot release ${releaseQty} rooms for roomType ${item.roomTypeId} on ${item.inventoryDate} (only ${row.reservedRooms} reserved)`,
          );
        }
        const maxSellable = row.totalRooms - row.blockedRooms;
        if (row.availableRooms + releaseQty > maxSellable) {
          throw new ConflictException(
            `Release would exceed sellable inventory on ${item.inventoryDate}`,
          );
        }
      }
    }

    for (const item of nonZeroDeltas) {
      const row = lockedByKey.get(`${item.roomTypeId}:${item.inventoryDate}`)!;
      const nextReserved = row.reservedRooms + item.delta;
      const nextAvailable = row.totalRooms - row.blockedRooms - nextReserved;

      await tx.inventoryDay.update({
        where: { id: row.id },
        data: {
          reservedRooms: nextReserved,
          availableRooms: nextAvailable,
          version: { increment: 1 },
        },
      });
    }
  }

  /**
   * Reconciles an OTA reservation while the caller holds its reservation row lock.
   * Old room quantities describe demand. Only ACTIVE ledger quantities describe holds.
   */
  async reconcileOtaReservationInTx(
    tx: Prisma.TransactionClient,
    scope: { tenantId: string; propertyId: string; reservationId: string },
    previousStays: InventoryStayAllocation[],
    nextStays: InventoryStayAllocation[],
  ): Promise<{ hasOverbooking: boolean; releasedRoomNights: number }> {
    const inconsistent = () => new ConflictException({
      error: 'OTA_ALLOCATION_INCONSISTENT',
      message: 'Existing OTA inventory allocations could not be verified',
    });
    const keyFor = (roomTypeId: string, date: string) => `${roomTypeId}:${date}`;
    let previousPairs: AggregatedStayPair[];
    try {
      previousPairs = previousStays.length ? this.prepareStayPairs(previousStays) : [];
    } catch (error) {
      if (error instanceof BadRequestException) throw inconsistent();
      throw error;
    }
    const nextPairs = nextStays.length ? this.prepareStayPairs(nextStays) : [];
    const active = await tx.reservationInventoryAllocation.findMany({
      where: { ...scope, status: ReservationAllocationStatus.ACTIVE },
    });
    const activeByKey = new Map(active.map((row) => [
      keyFor(row.roomTypeId, row.inventoryDate.toISOString().slice(0, 10)),
      row,
    ]));
    if (active.length !== previousPairs.length || activeByKey.size !== active.length) {
      throw inconsistent();
    }

    const previousKeys = new Set<string>();
    for (const pair of previousPairs) {
      const key = keyFor(pair.roomTypeId, pair.inventoryDate);
      previousKeys.add(key);
      const row = activeByKey.get(key);
      if (!row || row.requestedQty !== pair.quantity || row.releasedAt !== null ||
          row.allocatedQty < 0 || row.overbookedQty < 0 ||
          row.allocatedQty + row.overbookedQty !== row.requestedQty) {
        throw inconsistent();
      }
    }

    const nextByKey = new Map(nextPairs.map((pair) => [keyFor(pair.roomTypeId, pair.inventoryDate), pair]));
    const pairs = [
      ...previousPairs,
      ...nextPairs.filter((pair) => !previousKeys.has(keyFor(pair.roomTypeId, pair.inventoryDate))),
    ].sort((a, b) => a.roomTypeId.localeCompare(b.roomTypeId) || a.inventoryDate.localeCompare(b.inventoryDate));

    if (!pairs.length) return { hasOverbooking: false, releasedRoomNights: 0 };

    const inventoryByKey = await this.lockStayRowsInTx(tx, pairs, previousKeys);
    const inventoryIds = pairs.map((pair) => {
      const row = inventoryByKey.get(keyFor(pair.roomTypeId, pair.inventoryDate));
      if (!row) throw inconsistent();
      return row.id;
    });
    const mismatches = await this.findInconsistentReservedInventoryTx(tx, scope, inventoryIds);
    if (mismatches.length) throw inconsistent();

    const releaseIds: string[] = [];
    const episodes: Prisma.ReservationInventoryAllocationCreateManyInput[] = [];
    const deltas: { row: LockedInventoryRow; delta: number }[] = [];
    let hasOverbooking = false;
    let releasedRoomNights = 0;

    for (const pair of pairs) {
      const key = keyFor(pair.roomTypeId, pair.inventoryDate);
      const old = activeByKey.get(key);
      const requestedQty = nextByKey.get(key)?.quantity ?? 0;
      if (old && old.requestedQty === requestedQty) {
        hasOverbooking ||= old.overbookedQty > 0;
        continue;
      }

      const row = inventoryByKey.get(key);
      if (!row) throw inconsistent();

      const previousAllocated = old?.allocatedQty ?? 0;
      const allocatedQty = Math.min(requestedQty, previousAllocated + row.availableRooms);
      const overbookedQty = requestedQty - allocatedQty;
      const delta = allocatedQty - previousAllocated;
      if (delta) deltas.push({ row, delta });
      if (old) releaseIds.push(old.id);
      if (delta < 0) releasedRoomNights -= delta;

      if (requestedQty > 0) {
        hasOverbooking ||= overbookedQty > 0;
        episodes.push({
          ...scope,
          roomTypeId: pair.roomTypeId,
          inventoryDate: this.parseUtcDate(pair.inventoryDate),
          requestedQty,
          allocatedQty,
          overbookedQty,
        });
      }
    }

    for (const { row, delta } of deltas) {
      await tx.inventoryDay.update({
        where: { id: row.id },
        data: {
          reservedRooms: row.reservedRooms + delta,
          availableRooms: row.availableRooms - delta,
          version: { increment: 1 },
        },
      });
    }

    if (releaseIds.length) {
      const released = await tx.reservationInventoryAllocation.updateMany({
        where: { ...scope, id: { in: releaseIds }, status: ReservationAllocationStatus.ACTIVE },
        data: { status: ReservationAllocationStatus.RELEASED, releasedAt: new Date() },
      });
      if (released.count !== releaseIds.length) throw inconsistent();
    }
    if (episodes.length) {
      await tx.reservationInventoryAllocation.createMany({ data: episodes });
    }

    return { hasOverbooking, releasedRoomNights };
  }

  // Reconcile committed holds after locking the inventory days. Calendar blocks are accounted
  // for separately in availableRooms. A full join detects missing and unexpected OTA episodes.
  private findInconsistentReservedInventoryTx(
    tx: Prisma.TransactionClient,
    scope: { tenantId: string; propertyId: string },
    inventoryIds: string[],
  ): Promise<{ id: string }[]> {
    const ids = Prisma.join(inventoryIds.map((id) => Prisma.sql`${id}::uuid`));
    return tx.$queryRaw<{ id: string }[]>`
      WITH affected_days AS (
        SELECT "id", "tenantId", "propertyId", "roomTypeId", "inventoryDate", "reservedRooms"
        FROM "inventory_days"
        WHERE "tenantId" = ${scope.tenantId}::uuid
          AND "propertyId" = ${scope.propertyId}::uuid
          AND "id" IN (${ids})
      ), room_demand AS (
        SELECT day."id" AS "dayId", reservation."id" AS "reservationId", reservation."source",
               SUM(room."quantity") AS "requestedQty", BOOL_AND(room."quantity" > 0) AS valid
        FROM affected_days AS day
        JOIN "reservation_rooms" AS room
          ON room."tenantId" = day."tenantId" AND room."roomTypeId" = day."roomTypeId"
        JOIN "reservations" AS reservation
          ON reservation."id" = room."reservationId"
          AND reservation."tenantId" = day."tenantId"
          AND reservation."propertyId" = day."propertyId"
        WHERE day."inventoryDate" >= reservation."checkInDate"
          AND day."inventoryDate" < reservation."checkOutDate"
          AND reservation."status" <> 'CANCELLED'
          AND (reservation."source" <> 'DIRECT' OR reservation."status" IN ('CONFIRMED', 'MODIFIED'))
        GROUP BY day."id", reservation."id", reservation."source"
      ), active_allocations AS (
        SELECT day."id" AS "dayId", allocation."reservationId", allocation."requestedQty",
               allocation."allocatedQty", allocation."overbookedQty", allocation."releasedAt"
        FROM affected_days AS day
        JOIN "reservation_inventory_allocations" AS allocation
          ON allocation."tenantId" = day."tenantId"
          AND allocation."propertyId" = day."propertyId"
          AND allocation."roomTypeId" = day."roomTypeId"
          AND allocation."inventoryDate" = day."inventoryDate"
        WHERE allocation."status" = 'ACTIVE'
      ), expected_holds AS (
        SELECT "dayId", "requestedQty" AS quantity, valid
        FROM room_demand WHERE "source" = 'DIRECT'
        UNION ALL
        SELECT COALESCE(demand."dayId", allocation."dayId"), allocation."allocatedQty",
               demand."reservationId" IS NOT NULL AND allocation."reservationId" IS NOT NULL
                 AND demand.valid AND demand."requestedQty" = allocation."requestedQty"
                 AND allocation."releasedAt" IS NULL
                 AND allocation."allocatedQty" >= 0 AND allocation."overbookedQty" >= 0
                 AND allocation."allocatedQty" + allocation."overbookedQty" = allocation."requestedQty"
        FROM (SELECT * FROM room_demand WHERE "source" <> 'DIRECT') AS demand
        FULL JOIN active_allocations AS allocation
          ON allocation."dayId" = demand."dayId"
          AND allocation."reservationId" = demand."reservationId"
      )
      SELECT day."id"
      FROM affected_days AS day
      LEFT JOIN expected_holds AS holds ON holds."dayId" = day."id"
      GROUP BY day."id", day."reservedRooms"
      HAVING day."reservedRooms" <> COALESCE(SUM(holds.quantity), 0)
        OR BOOL_OR(holds.valid IS FALSE)
    `;
  }

  prepareStayPairs(allocations: InventoryStayAllocation[]): AggregatedStayPair[] {
    if (!allocations || allocations.length === 0) {
      throw new BadRequestException('At least one inventory allocation is required');
    }

    const aggregated = new Map<string, AggregatedStayPair>();

    for (const item of allocations) {
      if (!Number.isInteger(item.quantity) || item.quantity < 1) {
        throw new BadRequestException('Allocation quantity must be a positive integer');
      }
      const nights = this.expandStayNights(item.checkInDate, item.checkOutDate);

      for (const inventoryDate of nights) {
        const key = `${item.tenantId}:${item.propertyId}:${item.roomTypeId}:${inventoryDate}`;
        const existing = aggregated.get(key);
        if (existing) {
          existing.quantity += item.quantity;
        } else {
          aggregated.set(key, {
            tenantId: item.tenantId,
            propertyId: item.propertyId,
            roomTypeId: item.roomTypeId,
            inventoryDate,
            quantity: item.quantity,
          });
        }
      }
    }

    return Array.from(aggregated.values()).sort((a, b) => {
      const rtCmp = a.roomTypeId.localeCompare(b.roomTypeId);
      if (rtCmp !== 0) return rtCmp;
      return a.inventoryDate.localeCompare(b.inventoryDate);
    });
  }

  private expandStayNights(checkInStr: string, checkOutStr: string): string[] {
    const checkIn = this.parseUtcDate(checkInStr);
    const checkOut = this.parseUtcDate(checkOutStr);
    if (checkOut <= checkIn) {
      throw new BadRequestException('checkOutDate must be strictly after checkInDate');
    }
    const diffDays = Math.floor((checkOut.getTime() - checkIn.getTime()) / 86400000);
    if (diffDays > this.maxRangeDays) {
      throw new BadRequestException(`Stay length cannot exceed ${this.maxRangeDays} nights`);
    }

    const nights: string[] = [];
    for (let i = 0; i < diffDays; i++) {
      const d = new Date(checkIn.getTime() + i * 86400000);
      nights.push(d.toISOString().slice(0, 10));
    }
    return nights;
  }

  private async lockStayRowsInTx(
    tx: Prisma.TransactionClient,
    pairs: AggregatedStayPair[],
    existingOnlyKeys: ReadonlySet<string> = new Set(),
  ): Promise<Map<string, LockedInventoryRow>> {
    // Verify unique (tenantId, propertyId, roomTypeId) ownership inside caller's tx
    const roomTypeMap = new Map<string, { tenantId: string; propertyId: string; totalPhysicalRooms: number }>();
    for (const pair of pairs) {
      const rtKey = `${pair.tenantId}:${pair.propertyId}:${pair.roomTypeId}`;
      if (!roomTypeMap.has(rtKey)) {
        const rt = await tx.roomType.findFirst({
          where: {
            id: pair.roomTypeId,
            propertyId: pair.propertyId,
            tenantId: pair.tenantId,
          },
          select: { id: true, totalPhysicalRooms: true },
        });
        if (!rt) {
          throw new NotFoundException(
            `RoomType ${pair.roomTypeId} not found for property ${pair.propertyId}`,
          );
        }
        roomTypeMap.set(rtKey, {
          tenantId: pair.tenantId,
          propertyId: pair.propertyId,
          totalPhysicalRooms: rt.totalPhysicalRooms,
        });
      }
    }

    // Initialize missing dates in deterministic sorted order. Existing OTA holds
    // must be checked against the inventory rows already present in the database.
    for (const pair of pairs) {
      if (existingOnlyKeys.has(`${pair.roomTypeId}:${pair.inventoryDate}`)) continue;
      const rt = roomTypeMap.get(`${pair.tenantId}:${pair.propertyId}:${pair.roomTypeId}`)!;
      await tx.$executeRaw`
        INSERT INTO "inventory_days" (
          "id", "tenantId", "propertyId", "roomTypeId", "inventoryDate",
          "totalRooms", "blockedRooms", "reservedRooms", "availableRooms",
          "stopSell", "minimumStay", "version", "createdAt", "updatedAt"
        )
        VALUES (
          ${randomUUID()}::uuid, ${pair.tenantId}::uuid, ${pair.propertyId}::uuid,
          ${pair.roomTypeId}::uuid, ${pair.inventoryDate}::date,
          ${rt.totalPhysicalRooms}, 0, 0, ${rt.totalPhysicalRooms},
          false, 1, 1, NOW(), NOW()
        )
        ON CONFLICT ("tenantId", "propertyId", "roomTypeId", "inventoryDate") DO NOTHING
      `;
    }

    const tupleConditions = Prisma.join(
      pairs.map(
        (p) =>
          Prisma.sql`(${p.tenantId}::uuid, ${p.propertyId}::uuid, ${p.roomTypeId}::uuid, ${p.inventoryDate}::date)`,
      ),
    );

    const lockedRows = await tx.$queryRaw<LockedInventoryRow[]>`
      SELECT
        "id",
        "roomTypeId",
        "inventoryDate",
        "totalRooms",
        "blockedRooms",
        "reservedRooms",
        "availableRooms",
        "stopSell",
        "minimumStay",
        "maximumStay",
        "version"
      FROM "inventory_days"
      WHERE ("tenantId", "propertyId", "roomTypeId", "inventoryDate") IN (${tupleConditions})
      ORDER BY "roomTypeId" ASC, "inventoryDate" ASC
      FOR UPDATE
    `;

    const byKey = new Map<string, LockedInventoryRow>();
    for (const row of lockedRows) {
      const dateStr = row.inventoryDate.toISOString().slice(0, 10);
      byKey.set(`${row.roomTypeId}:${dateStr}`, row);
    }
    return byKey;
  }

  async updateStopSell(
    tenant: TenantContext,
    propertyId: string,
    dto: StopSellUpdateDto,
    idempotencyKey?: string,
    ipAddress?: string,
  ) {
    return this.bulkUpdate(
      tenant,
      propertyId,
      {
        roomTypeId: dto.roomTypeId,
        fromDate: dto.fromDate,
        toDate: dto.toDate,
        stopSell: dto.stopSell,
      },
      idempotencyKey,
      ipAddress,
      'INVENTORY_STOP_SELL_UPDATED',
    );
  }

  async getHistory(
    tenant: TenantContext,
    propertyId: string,
    query: InventoryHistoryQueryDto,
  ) {
    await this.assertPropertyAccess(tenant, propertyId);
    const page = query.page ?? 1;
    const limit = query.limit ?? 25;

    const where: Prisma.AuditLogWhereInput = {
      tenantId: tenant.tenantId,
      resourceType: 'InventoryDay',
      metadataJson: {
        path: ['propertyId'],
        equals: propertyId,
      },
    };

    const [items, total] = await Promise.all([
      this.prisma.auditLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.auditLog.count({ where }),
    ]);

    return { items, total, page, limit };
  }

  private async executeWithIdempotency<T>(
    tenantId: string,
    endpoint: string,
    idempotencyKey: string | undefined,
    fn: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    return this.prisma.$transaction(
      async (tx) => {
        if (idempotencyKey) {
          const existing = await tx.inventoryIdempotencyKey.findUnique({
            where: {
              tenantId_endpoint_idempotencyKey: {
                tenantId,
                endpoint,
                idempotencyKey,
              },
            },
          });
          if (existing) {
            return existing.responseJson as T;
          }
        }

        const result = await fn(tx);

        if (idempotencyKey) {
          await tx.inventoryIdempotencyKey.create({
            data: {
              tenantId,
              endpoint,
              idempotencyKey,
              responseJson: result as Prisma.InputJsonValue,
            },
          });
        }

        return result;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
    );
  }

  private async ensureAndLockRows(
    tx: Prisma.TransactionClient,
    tenantId: string,
    propertyId: string,
    roomType: { id: string; totalPhysicalRooms: number },
    dates: string[],
  ): Promise<LockedInventoryRow[]> {
    for (const d of dates) {
      await tx.$executeRaw`
        INSERT INTO "inventory_days" (
          "id", "tenantId", "propertyId", "roomTypeId", "inventoryDate",
          "totalRooms", "blockedRooms", "reservedRooms", "availableRooms",
          "stopSell", "minimumStay", "version", "createdAt", "updatedAt"
        )
        VALUES (
          ${randomUUID()}::uuid, ${tenantId}::uuid, ${propertyId}::uuid, ${roomType.id}::uuid, ${d}::date,
          ${roomType.totalPhysicalRooms}, 0, 0, ${roomType.totalPhysicalRooms},
          false, 1, 1, NOW(), NOW()
        )
        ON CONFLICT ("tenantId", "propertyId", "roomTypeId", "inventoryDate") DO NOTHING
      `;
    }

    const fromDate = dates[0];
    const toDate = dates[dates.length - 1];

    return tx.$queryRaw<LockedInventoryRow[]>`
      SELECT
        "id",
        "inventoryDate",
        "totalRooms",
        "blockedRooms",
        "reservedRooms",
        "availableRooms",
        "stopSell",
        "minimumStay",
        "maximumStay",
        "version"
      FROM "inventory_days"
      WHERE "tenantId" = ${tenantId}::uuid
        AND "propertyId" = ${propertyId}::uuid
        AND "roomTypeId" = ${roomType.id}::uuid
        AND "inventoryDate" >= ${fromDate}::date
        AND "inventoryDate" <= ${toDate}::date
      ORDER BY "inventoryDate" ASC
      FOR UPDATE
    `;
  }

  private async assertPropertyAccess(tenant: TenantContext, propertyId: string) {
    const property = await this.prisma.property.findFirst({
      where: { id: propertyId, tenantId: tenant.tenantId },
      select: { id: true, tenantId: true },
    });
    if (!property) {
      throw new NotFoundException('Property not found');
    }

    const isTenantWideAdmin =
      tenant.role === UserRole.TENANT_OWNER || tenant.role === UserRole.HOTEL_ADMIN;
    if (!isTenantWideAdmin && !tenant.propertyIds.includes(propertyId)) {
      throw new ForbiddenException('You do not have access to this property');
    }
    return property;
  }

  private async assertAccess(tenant: TenantContext, propertyId: string, roomTypeId: string) {
    await this.assertPropertyAccess(tenant, propertyId);
    const roomType = await this.prisma.roomType.findFirst({
      where: { id: roomTypeId, propertyId, tenantId: tenant.tenantId },
      select: { id: true, totalPhysicalRooms: true },
    });
    if (!roomType) {
      throw new NotFoundException('Room type not found');
    }
    return roomType;
  }

  private parseUtcDate(dateStr: string): Date {
    const parsed = new Date(`${dateStr}T00:00:00.000Z`);
    if (Number.isNaN(parsed.getTime())) {
      throw new BadRequestException(`Invalid date: ${dateStr}`);
    }
    return parsed;
  }

  private expandDateRange(fromStr: string, toStr: string): string[] {
    const start = this.parseUtcDate(fromStr);
    const end = this.parseUtcDate(toStr);
    if (end < start) {
      throw new BadRequestException('End date must be on or after start date');
    }
    const diffDays = Math.floor((end.getTime() - start.getTime()) / 86400000) + 1;
    if (diffDays > this.maxRangeDays) {
      throw new BadRequestException(`Date range cannot exceed ${this.maxRangeDays} days`);
    }

    const dates: string[] = [];
    for (let i = 0; i < diffDays; i++) {
      const current = new Date(start.getTime() + i * 86400000);
      dates.push(current.toISOString().slice(0, 10));
    }
    return dates;
  }

  private toItem(row: {
    id: string;
    tenantId: string;
    propertyId: string;
    roomTypeId: string;
    inventoryDate: Date;
    totalRooms: number;
    blockedRooms: number;
    reservedRooms: number;
    availableRooms: number;
    stopSell: boolean;
    minimumStay: number;
    maximumStay: number | null;
  }): InventoryDayItem {
    return {
      id: row.id,
      tenantId: row.tenantId,
      propertyId: row.propertyId,
      roomTypeId: row.roomTypeId,
      inventoryDate: row.inventoryDate.toISOString().slice(0, 10),
      totalRooms: row.totalRooms,
      blockedRooms: row.blockedRooms,
      reservedRooms: row.reservedRooms,
      availableRooms: row.availableRooms,
      stopSell: row.stopSell,
      minimumStay: row.minimumStay,
      maximumStay: row.maximumStay,
      isDefaulted: false,
    };
  }
}

