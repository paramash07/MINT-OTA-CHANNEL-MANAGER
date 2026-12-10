import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, type Reservation } from '@prisma/client';
import {
  NightlyRateSnapshot,
  PaginatedResponse,
  ReservationDetail,
  ReservationEventStatus,
  ReservationEventType,
  ReservationSource,
  ReservationStatus,
  ReservationSummary,
  UserRole,
} from '@mint/shared';
import { createHash, randomBytes, randomUUID } from 'crypto';
import { TenantContext } from '../auth/types/auth-request.types';
import { InventoryService, InventoryStayAllocation } from '../inventory/inventory.service';
import { PrismaService } from '../prisma/prisma.service';
import { CreateReservationDto } from './dto/create-reservation.dto';
import {
  CancelReservationDto,
  ListReservationsQueryDto,
  ModifyReservationDto,
  ReservationHistoryQueryDto,
  ReservationSortField,
  SortOrder,
} from './dto/reservation-operations.dto';

interface IdempotencyRow {
  id: string;
  requestHash: string;
  status: string;
  responseJson: Prisma.JsonValue | null;
}

interface LockedReservationRow {
  id: string;
  reservationCode: string;
  tenantId: string;
  propertyId: string;
  source: string;
  externalReservationId: string | null;
  status: string;
  checkInDate: Date;
  checkOutDate: Date;
  nights: number;
  currency: string;
  totalAmount: Prisma.Decimal;
  guestName: string;
  guestEmail: string | null;
  guestPhone: string | null;
  specialRequests: string | null;
  bookedAt: Date;
  cancelledAt: Date | null;
  cancellationReason: string | null;
  version: number;
}

@Injectable()
export class ReservationsService {
  private readonly maxStayNights = 90;
  private readonly createEndpointKey = 'POST:/reservations';

  constructor(
    private readonly prisma: PrismaService,
    private readonly inventoryService: InventoryService,
  ) {}

  async listReservations(
    tenant: TenantContext,
    propertyId: string,
    query: ListReservationsQueryDto = {},
  ): Promise<PaginatedResponse<ReservationSummary>> {
    await this.assertPropertyAccessTx(this.prisma, tenant, propertyId);

    const page = query.page ?? 1;
    const limit = query.limit ?? 20;

    const where: Prisma.ReservationWhereInput = {
      tenantId: tenant.tenantId,
      propertyId,
      ...(query.status ? { status: query.status } : {}),
      ...(query.source ? { source: query.source } : {}),
      ...(query.checkInFrom || query.checkInTo
        ? {
            checkInDate: {
              ...(query.checkInFrom ? { gte: this.parseUtcDate(query.checkInFrom) } : {}),
              ...(query.checkInTo ? { lte: this.parseUtcDate(query.checkInTo) } : {}),
            },
          }
        : {}),
      ...(query.checkOutFrom || query.checkOutTo
        ? {
            checkOutDate: {
              ...(query.checkOutFrom ? { gte: this.parseUtcDate(query.checkOutFrom) } : {}),
              ...(query.checkOutTo ? { lte: this.parseUtcDate(query.checkOutTo) } : {}),
            },
          }
        : {}),
      ...(query.search?.trim()
        ? {
            OR: [
              { reservationCode: { contains: query.search.trim(), mode: 'insensitive' } },
              { guestName: { contains: query.search.trim(), mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const sortField = query.sortBy ?? ReservationSortField.BOOKED_AT;
    const sortOrder = query.sortOrder ?? SortOrder.DESC;

    const [rows, total] = await Promise.all([
      this.prisma.reservation.findMany({
        where,
        orderBy: { [sortField]: sortOrder },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.reservation.count({ where }),
    ]);

    return {
      items: rows.map((r) => this.toSummary(r)),
      total,
      page,
      limit,
    };
  }

  async getReservation(
    tenant: TenantContext,
    propertyId: string,
    reservationId: string,
  ): Promise<ReservationDetail & { history: unknown[] }> {
    await this.assertPropertyAccessTx(this.prisma, tenant, propertyId);

    const reservation = await this.prisma.reservation.findFirst({
      where: {
        id: reservationId,
        tenantId: tenant.tenantId,
        propertyId,
      },
      include: {
        rooms: { orderBy: { createdAt: 'asc' } },
        events: { orderBy: { createdAt: 'desc' } },
      },
    });

    if (!reservation) {
      throw new NotFoundException('Reservation not found');
    }

    const history = await this.prisma.auditLog.findMany({
      where: {
        tenantId: tenant.tenantId,
        resourceType: 'Reservation',
        resourceId: reservation.id,
      },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });

    return {
      ...this.toDetail(reservation, reservation.rooms, reservation.events),
      history,
    };
  }

  async getReservationHistory(
    tenant: TenantContext,
    propertyId: string,
    reservationId: string,
    query: ReservationHistoryQueryDto = {},
  ) {
    await this.assertPropertyAccessTx(this.prisma, tenant, propertyId);

    const exists = await this.prisma.reservation.findFirst({
      where: { id: reservationId, tenantId: tenant.tenantId, propertyId },
      select: { id: true },
    });
    if (!exists) {
      throw new NotFoundException('Reservation not found');
    }

    const page = query.page ?? 1;
    const limit = query.limit ?? 25;

    const where: Prisma.AuditLogWhereInput = {
      tenantId: tenant.tenantId,
      resourceType: 'Reservation',
      resourceId: reservationId,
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

  async createReservation(
    tenant: TenantContext,
    propertyId: string,
    dto: CreateReservationDto,
    idempotencyKey?: string,
    ipAddress?: string,
  ): Promise<ReservationDetail> {
    const stayNights = this.expandStayNights(dto.checkInDate, dto.checkOutDate);
    const nightsCount = stayNights.length;
    const trimmedIdemKey = idempotencyKey?.trim() || undefined;
    const requestHash = this.computeRequestHash(this.createEndpointKey, { propertyId, dto });

    return this.prisma.$transaction(
      async (tx) => {
        const property = await this.assertPropertyAccessTx(tx, tenant, propertyId);
        if (trimmedIdemKey) {
          const replay = await this.claimOrReplayIdempotency(
            tx,
            tenant.tenantId,
            this.createEndpointKey,
            trimmedIdemKey,
            requestHash,
          );
          if (replay) {
            return replay;
          }
        }

        let totalAmountDecimal = new Prisma.Decimal(0);
        let totalRoomQuantity = 0;

        const preparedRooms: Array<{
          roomTypeId: string;
          ratePlanId: string | null;
          quantity: number;
          adults: number;
          children: number;
          nightlyRates: NightlyRateSnapshot[];
          subtotalDecimal: Prisma.Decimal;
        }> = [];

        for (const item of dto.rooms) {
          const roomType = await this.validateRoomAndPlanTx(
            tx,
            tenant.tenantId,
            property.id,
            item.roomTypeId,
            item.ratePlanId ?? null,
          );

          const nightlyRates: NightlyRateSnapshot[] = [];
          let unitStaySum = new Prisma.Decimal(0);

          for (const dateStr of stayNights) {
            const nightlyDecimal = await this.resolveNightlyRateTx(
              tx,
              tenant.tenantId,
              property.id,
              property.currency,
              roomType,
              item.ratePlanId ?? null,
              dateStr,
            );
            unitStaySum = unitStaySum.add(nightlyDecimal);
            nightlyRates.push({
              date: dateStr,
              baseRate: Number(nightlyDecimal.toFixed(2)),
              currency: property.currency,
            });
          }

          const subtotalDecimal = unitStaySum.mul(item.quantity);
          totalAmountDecimal = totalAmountDecimal.add(subtotalDecimal);
          totalRoomQuantity += item.quantity;

          preparedRooms.push({
            roomTypeId: roomType.id,
            ratePlanId: item.ratePlanId ?? null,
            quantity: item.quantity,
            adults: item.adults,
            children: item.children,
            nightlyRates,
            subtotalDecimal,
          });
        }

        await this.inventoryService.allocateInventoryInTx(
          tx,
          preparedRooms.map((r) => ({
            tenantId: tenant.tenantId,
            propertyId: property.id,
            roomTypeId: r.roomTypeId,
            checkInDate: dto.checkInDate,
            checkOutDate: dto.checkOutDate,
            quantity: r.quantity,
          })),
        );

        const reservation = await this.createReservationWithRetryTx(tx, {
          tenantId: tenant.tenantId,
          propertyId: property.id,
          checkInDate: this.parseUtcDate(dto.checkInDate),
          checkOutDate: this.parseUtcDate(dto.checkOutDate),
          nights: nightsCount,
          currency: property.currency,
          totalAmount: totalAmountDecimal,
          guestName: dto.guestName.trim(),
          guestEmail: dto.guestEmail?.trim().toLowerCase() || null,
          guestPhone: dto.guestPhone?.trim() || null,
          specialRequests: dto.specialRequests?.trim() || null,
        });

        const createdRooms = [];
        for (const r of preparedRooms) {
          const roomRow = await tx.reservationRoom.create({
            data: {
              tenantId: tenant.tenantId,
              reservationId: reservation.id,
              roomTypeId: r.roomTypeId,
              ratePlanId: r.ratePlanId,
              quantity: r.quantity,
              adults: r.adults,
              children: r.children,
              nightlyRatesJson: r.nightlyRates as unknown as Prisma.InputJsonValue,
              subtotalAmount: r.subtotalDecimal,
            },
          });
          createdRooms.push(roomRow);
        }

        await tx.auditLog.create({
          data: {
            tenantId: tenant.tenantId,
            actorUserId: tenant.userId,
            action: 'RESERVATION_CREATED',
            resourceType: 'Reservation',
            resourceId: reservation.id,
            metadataJson: {
              reservationCode: reservation.reservationCode,
              propertyId: property.id,
              source: ReservationSource.DIRECT,
              roomAllocationsCount: createdRooms.length,
              totalRoomQuantity,
              nights: nightsCount,
              currency: property.currency,
              totalAmount: Number(totalAmountDecimal.toFixed(2)),
            } as Prisma.InputJsonValue,
            ipAddress: ipAddress ?? null,
          },
        });

        const detail = this.toDetail(reservation, createdRooms, []);

        if (trimmedIdemKey) {
          await tx.reservationIdempotencyKey.update({
            where: {
              tenantId_endpoint_idempotencyKey: {
                tenantId: tenant.tenantId,
                endpoint: this.createEndpointKey,
                idempotencyKey: trimmedIdemKey,
              },
            },
            data: {
              status: 'COMPLETED',
              responseJson: detail as unknown as Prisma.InputJsonValue,
            },
          });
        }

        return detail;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
    );
  }

  async modifyReservation(
    tenant: TenantContext,
    propertyId: string,
    reservationId: string,
    dto: ModifyReservationDto,
    idempotencyKey: string | undefined,
    ipAddress?: string,
  ): Promise<ReservationDetail> {
    const trimmedIdemKey = idempotencyKey?.trim();
    if (!trimmedIdemKey) {
      throw new BadRequestException('Idempotency-Key header is required for reservation modifications');
    }

    const endpointKey = `PATCH:/reservations/${reservationId}`;
    const requestHash = this.computeRequestHash(endpointKey, { propertyId, reservationId, dto });

    return this.prisma.$transaction(
      async (tx) => {
        const property = await this.assertPropertyAccessTx(tx, tenant, propertyId);
        const replay = await this.claimOrReplayIdempotency(
          tx,
          tenant.tenantId,
          endpointKey,
          trimmedIdemKey,
          requestHash,
        );
        if (replay) {
          return replay;
        }

        const existing = await this.lockReservationTx(tx, tenant.tenantId, property.id, reservationId);

        if (existing.status === ReservationStatus.CANCELLED) {
          throw new ConflictException('Cancelled reservations cannot be modified');
        }
        if (existing.version !== dto.expectedVersion) {
          throw new ConflictException(
            `Reservation was modified concurrently (expected version ${dto.expectedVersion}, actual ${existing.version})`,
          );
        }

        const oldRooms = await tx.reservationRoom.findMany({
          where: { reservationId: existing.id, tenantId: tenant.tenantId },
          orderBy: { createdAt: 'asc' },
        });

        const oldCheckInStr = existing.checkInDate.toISOString().slice(0, 10);
        const oldCheckOutStr = existing.checkOutDate.toISOString().slice(0, 10);
        const newCheckInStr = dto.checkInDate ?? oldCheckInStr;
        const newCheckOutStr = dto.checkOutDate ?? oldCheckOutStr;

        const stayNights = this.expandStayNights(newCheckInStr, newCheckOutStr);
        const nightsCount = stayNights.length;

        // Build lookup of existing nightly rates for unchanged (roomTypeId, ratePlanId, date)
        const preservedPriceMap = new Map<string, Prisma.Decimal>();
        for (const oldRoom of oldRooms) {
          const snapshots = oldRoom.nightlyRatesJson as unknown as NightlyRateSnapshot[];
          if (Array.isArray(snapshots)) {
            for (const snap of snapshots) {
              preservedPriceMap.set(
                `${oldRoom.roomTypeId}:${oldRoom.ratePlanId ?? 'null'}:${snap.date}`,
                new Prisma.Decimal(snap.baseRate),
              );
            }
          }
        }

        const requestedRooms =
          dto.rooms ??
          oldRooms.map((r) => ({
            roomTypeId: r.roomTypeId,
            ratePlanId: r.ratePlanId ?? undefined,
            quantity: r.quantity,
            adults: r.adults,
            children: r.children,
          }));

        let totalAmountDecimal = new Prisma.Decimal(0);
        const preparedRooms: Array<{
          roomTypeId: string;
          ratePlanId: string | null;
          quantity: number;
          adults: number;
          children: number;
          nightlyRates: NightlyRateSnapshot[];
          subtotalDecimal: Prisma.Decimal;
        }> = [];

        for (const item of requestedRooms) {
          const roomType = await this.validateRoomAndPlanTx(
            tx,
            tenant.tenantId,
            property.id,
            item.roomTypeId,
            item.ratePlanId ?? null,
          );

          const nightlyRates: NightlyRateSnapshot[] = [];
          let unitStaySum = new Prisma.Decimal(0);

          for (const dateStr of stayNights) {
            const preservedKey = `${roomType.id}:${item.ratePlanId ?? 'null'}:${dateStr}`;
            const preserved = preservedPriceMap.get(preservedKey);
            const nightlyDecimal =
              preserved ??
              (await this.resolveNightlyRateTx(
                tx,
                tenant.tenantId,
                property.id,
                property.currency,
                roomType,
                item.ratePlanId ?? null,
                dateStr,
              ));
            unitStaySum = unitStaySum.add(nightlyDecimal);
            nightlyRates.push({
              date: dateStr,
              baseRate: Number(nightlyDecimal.toFixed(2)),
              currency: property.currency,
            });
          }

          const subtotalDecimal = unitStaySum.mul(item.quantity);
          totalAmountDecimal = totalAmountDecimal.add(subtotalDecimal);

          preparedRooms.push({
            roomTypeId: roomType.id,
            ratePlanId: item.ratePlanId ?? null,
            quantity: item.quantity,
            adults: item.adults,
            children: item.children,
            nightlyRates,
            subtotalDecimal,
          });
        }

        const oldAllocations: InventoryStayAllocation[] = oldRooms.map((r) => ({
          tenantId: tenant.tenantId,
          propertyId: property.id,
          roomTypeId: r.roomTypeId,
          checkInDate: oldCheckInStr,
          checkOutDate: oldCheckOutStr,
          quantity: r.quantity,
        }));

        const newAllocations: InventoryStayAllocation[] = preparedRooms.map((r) => ({
          tenantId: tenant.tenantId,
          propertyId: property.id,
          roomTypeId: r.roomTypeId,
          checkInDate: newCheckInStr,
          checkOutDate: newCheckOutStr,
          quantity: r.quantity,
        }));

        const isOta = existing.source !== ReservationSource.DIRECT;
        const otaInventory = isOta
          ? await this.inventoryService.reconcileOtaReservationInTx(
              tx,
              { tenantId: tenant.tenantId, propertyId: property.id, reservationId: existing.id },
              oldAllocations,
              newAllocations,
            )
          : undefined;
        if (!isOta) {
          await this.inventoryService.applyReservationNetDeltaInTx(tx, oldAllocations, newAllocations);
        }

        await tx.reservationRoom.deleteMany({
          where: { reservationId: existing.id, tenantId: tenant.tenantId },
        });

        const updatedRooms = [];
        for (const r of preparedRooms) {
          const roomRow = await tx.reservationRoom.create({
            data: {
              tenantId: tenant.tenantId,
              reservationId: existing.id,
              roomTypeId: r.roomTypeId,
              ratePlanId: r.ratePlanId,
              quantity: r.quantity,
              adults: r.adults,
              children: r.children,
              nightlyRatesJson: r.nightlyRates as unknown as Prisma.InputJsonValue,
              subtotalAmount: r.subtotalDecimal,
            },
          });
          updatedRooms.push(roomRow);
        }

        const updatedReservation = await tx.reservation.update({
          where: { id: existing.id },
          data: {
            status: ReservationStatus.MODIFIED,
            checkInDate: this.parseUtcDate(newCheckInStr),
            checkOutDate: this.parseUtcDate(newCheckOutStr),
            nights: nightsCount,
            totalAmount: totalAmountDecimal,
            ...(dto.guestName !== undefined ? { guestName: dto.guestName.trim() } : {}),
            ...(dto.guestEmail !== undefined
              ? { guestEmail: dto.guestEmail.trim().toLowerCase() || null }
              : {}),
            ...(dto.guestPhone !== undefined
              ? { guestPhone: dto.guestPhone.trim() || null }
              : {}),
            ...(dto.specialRequests !== undefined
              ? { specialRequests: dto.specialRequests.trim() || null }
              : {}),
            ...(otaInventory && { hasOverbooking: otaInventory.hasOverbooking }),
            version: { increment: 1 },
          },
        });

        await tx.auditLog.create({
          data: {
            tenantId: tenant.tenantId,
            actorUserId: tenant.userId,
            action: 'RESERVATION_MODIFIED',
            resourceType: 'Reservation',
            resourceId: existing.id,
            metadataJson: {
              reservationCode: existing.reservationCode,
              propertyId: property.id,
              previousCheckIn: oldCheckInStr,
              previousCheckOut: oldCheckOutStr,
              newCheckIn: newCheckInStr,
              newCheckOut: newCheckOutStr,
              previousTotal: Number(existing.totalAmount),
              newTotal: Number(totalAmountDecimal.toFixed(2)),
              previousRoomQty: oldRooms.reduce((s, r) => s + r.quantity, 0),
              newRoomQty: preparedRooms.reduce((s, r) => s + r.quantity, 0),
              currency: property.currency,
            } as Prisma.InputJsonValue,
            ipAddress: ipAddress ?? null,
          },
        });

        const events = isOta
          ? [await this.recordStaffEventTx(tx, updatedReservation, ReservationEventType.MODIFY, requestHash)]
          : [];
        const detail = this.toDetail(updatedReservation, updatedRooms, events);

        await tx.reservationIdempotencyKey.update({
          where: {
            tenantId_endpoint_idempotencyKey: {
              tenantId: tenant.tenantId,
              endpoint: endpointKey,
              idempotencyKey: trimmedIdemKey,
            },
          },
          data: {
            status: 'COMPLETED',
            responseJson: detail as unknown as Prisma.InputJsonValue,
          },
        });

        return detail;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
    );
  }

  async cancelReservation(
    tenant: TenantContext,
    propertyId: string,
    reservationId: string,
    dto: CancelReservationDto,
    idempotencyKey: string | undefined,
    ipAddress?: string,
  ): Promise<ReservationDetail> {
    const trimmedIdemKey = idempotencyKey?.trim();
    if (!trimmedIdemKey) {
      throw new BadRequestException('Idempotency-Key header is required for reservation cancellation');
    }

    const endpointKey = `POST:/reservations/${reservationId}/cancel`;
    const requestHash = this.computeRequestHash(endpointKey, { propertyId, reservationId, dto });

    return this.prisma.$transaction(
      async (tx) => {
        const property = await this.assertPropertyAccessTx(tx, tenant, propertyId);
        const replay = await this.claimOrReplayIdempotency(
          tx,
          tenant.tenantId,
          endpointKey,
          trimmedIdemKey,
          requestHash,
        );
        if (replay) {
          return replay;
        }

        const existing = await this.lockReservationTx(tx, tenant.tenantId, property.id, reservationId);

        if (existing.status === ReservationStatus.CANCELLED) {
          throw new ConflictException('Reservation is already cancelled');
        }
        if (existing.version !== dto.expectedVersion) {
          throw new ConflictException(
            `Reservation was modified concurrently (expected version ${dto.expectedVersion}, actual ${existing.version})`,
          );
        }

        const rooms = await tx.reservationRoom.findMany({
          where: { reservationId: existing.id, tenantId: tenant.tenantId },
          orderBy: { createdAt: 'asc' },
        });

        const checkInStr = existing.checkInDate.toISOString().slice(0, 10);
        const checkOutStr = existing.checkOutDate.toISOString().slice(0, 10);

        const previousStays = rooms.map((r) => ({
          tenantId: tenant.tenantId,
          propertyId: property.id,
          roomTypeId: r.roomTypeId,
          checkInDate: checkInStr,
          checkOutDate: checkOutStr,
          quantity: r.quantity,
        }));
        const isOta = existing.source !== ReservationSource.DIRECT;
        const otaInventory = isOta
          ? await this.inventoryService.reconcileOtaReservationInTx(
              tx,
              { tenantId: tenant.tenantId, propertyId: property.id, reservationId: existing.id },
              previousStays,
              [],
            )
          : undefined;
        if (!isOta) {
          await this.inventoryService.releaseInventoryInTx(tx, previousStays);
        }

        const cancelled = await tx.reservation.update({
          where: { id: existing.id },
          data: {
            status: ReservationStatus.CANCELLED,
            cancelledAt: new Date(),
            cancellationReason: dto.cancellationReason?.trim() || null,
            ...(otaInventory && { hasOverbooking: otaInventory.hasOverbooking }),
            version: { increment: 1 },
          },
        });

        await tx.auditLog.create({
          data: {
            tenantId: tenant.tenantId,
            actorUserId: tenant.userId,
            action: 'RESERVATION_CANCELLED',
            resourceType: 'Reservation',
            resourceId: existing.id,
            metadataJson: {
              reservationCode: existing.reservationCode,
              propertyId: property.id,
              cancellationReason: cancelled.cancellationReason,
              ...(otaInventory
                ? { releasedRoomNights: otaInventory.releasedRoomNights }
                : { releasedRoomQty: rooms.reduce((s, r) => s + r.quantity, 0) }),
              nights: existing.nights,
            } as Prisma.InputJsonValue,
            ipAddress: ipAddress ?? null,
          },
        });

        const events = isOta
          ? [await this.recordStaffEventTx(tx, cancelled, ReservationEventType.CANCEL, requestHash)]
          : [];
        const detail = this.toDetail(cancelled, rooms, events);

        await tx.reservationIdempotencyKey.update({
          where: {
            tenantId_endpoint_idempotencyKey: {
              tenantId: tenant.tenantId,
              endpoint: endpointKey,
              idempotencyKey: trimmedIdemKey,
            },
          },
          data: {
            status: 'COMPLETED',
            responseJson: detail as unknown as Prisma.InputJsonValue,
          },
        });

        return detail;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
    );
  }

  private recordStaffEventTx(
    tx: Prisma.TransactionClient,
    reservation: Pick<Reservation, 'id' | 'tenantId' | 'source' | 'version'>,
    eventType: ReservationEventType,
    payloadHash: string,
  ) {
    return tx.reservationEvent.create({
      data: {
        tenantId: reservation.tenantId,
        reservationId: reservation.id,
        source: reservation.source,
        externalEventId: `staff:${reservation.id}:${reservation.version}`,
        eventType,
        payloadHash,
        status: ReservationEventStatus.PROCESSED,
        processedAt: new Date(),
      },
    });
  }

  private async lockReservationTx(
    tx: Prisma.TransactionClient,
    tenantId: string,
    propertyId: string,
    reservationId: string,
  ): Promise<LockedReservationRow> {
    const rows = await tx.$queryRaw<LockedReservationRow[]>`
      SELECT
        "id", "reservationCode", "tenantId", "propertyId", "source", "externalReservationId",
        "status", "checkInDate", "checkOutDate", "nights", "currency", "totalAmount",
        "guestName", "guestEmail", "guestPhone", "specialRequests",
        "bookedAt", "cancelledAt", "cancellationReason", "version"
      FROM "reservations"
      WHERE "id" = ${reservationId}::uuid
        AND "tenantId" = ${tenantId}::uuid
        AND "propertyId" = ${propertyId}::uuid
      FOR UPDATE
    `;

    if (!rows[0]) {
      throw new NotFoundException('Reservation not found');
    }
    return rows[0];
  }

  private async validateRoomAndPlanTx(
    tx: Prisma.TransactionClient,
    tenantId: string,
    propertyId: string,
    roomTypeId: string,
    ratePlanId: string | null,
  ) {
    const roomType = await tx.roomType.findFirst({
      where: { id: roomTypeId, propertyId, tenantId },
      select: { id: true, isActive: true, defaultBaseRate: true },
    });

    if (!roomType) {
      throw new NotFoundException(`Room type ${roomTypeId} not found`);
    }
    if (!roomType.isActive) {
      throw new BadRequestException(`Room type ${roomTypeId} is inactive`);
    }

    if (ratePlanId) {
      const ratePlan = await tx.ratePlan.findFirst({
        where: { id: ratePlanId, propertyId, tenantId },
        select: { id: true, roomTypeId: true, isActive: true },
      });
      if (!ratePlan) {
        throw new NotFoundException(`Rate plan ${ratePlanId} not found`);
      }
      if (!ratePlan.isActive) {
        throw new BadRequestException(`Rate plan ${ratePlanId} is inactive`);
      }
      if (ratePlan.roomTypeId && ratePlan.roomTypeId !== roomType.id) {
        throw new BadRequestException('Rate plan is not associated with the selected room type');
      }
    }

    return roomType;
  }

  private async claimOrReplayIdempotency(
    tx: Prisma.TransactionClient,
    tenantId: string,
    endpoint: string,
    idempotencyKey: string,
    requestHash: string,
  ): Promise<ReservationDetail | null> {
    await tx.$executeRaw`
      INSERT INTO "reservation_idempotency_keys" (
        "id", "tenantId", "endpoint", "idempotencyKey", "requestHash", "status", "createdAt", "updatedAt"
      )
      VALUES (
        ${randomUUID()}::uuid, ${tenantId}::uuid, ${endpoint},
        ${idempotencyKey}, ${requestHash}, 'CLAIMED', NOW(), NOW()
      )
      ON CONFLICT ("tenantId", "endpoint", "idempotencyKey") DO NOTHING
    `;

    const rows = await tx.$queryRaw<IdempotencyRow[]>`
      SELECT "id", "requestHash", "status", "responseJson"
      FROM "reservation_idempotency_keys"
      WHERE "tenantId" = ${tenantId}::uuid
        AND "endpoint" = ${endpoint}
        AND "idempotencyKey" = ${idempotencyKey}
      FOR UPDATE
    `;

    const row = rows[0];
    if (!row) {
      throw new ConflictException('Unable to claim idempotency key');
    }

    if (row.requestHash !== requestHash) {
      throw new ConflictException('Idempotency key cannot be reused with a different payload');
    }

    if (row.status === 'COMPLETED' && row.responseJson) {
      return row.responseJson as unknown as ReservationDetail;
    }

    return null;
  }

  private async resolveNightlyRateTx(
    tx: Prisma.TransactionClient,
    tenantId: string,
    propertyId: string,
    propertyCurrency: string,
    roomType: { id: string; defaultBaseRate: Prisma.Decimal },
    ratePlanId: string | null,
    dateStr: string,
  ): Promise<Prisma.Decimal> {
    if (ratePlanId) {
      const rateDay = await tx.rateDay.findUnique({
        where: {
          tenantId_propertyId_roomTypeId_ratePlanId_rateDate: {
            tenantId,
            propertyId,
            roomTypeId: roomType.id,
            ratePlanId,
            rateDate: this.parseUtcDate(dateStr),
          },
        },
        select: { baseRate: true, currency: true, isActive: true },
      });

      if (rateDay) {
        if (!rateDay.isActive) {
          throw new BadRequestException(`Rate for ${dateStr} is inactive`);
        }
        if (rateDay.currency.toUpperCase() !== propertyCurrency.toUpperCase()) {
          throw new BadRequestException(
            `Rate currency mismatch on ${dateStr}: expected ${propertyCurrency}, got ${rateDay.currency}`,
          );
        }
        if (rateDay.baseRate.lte(0)) {
          throw new BadRequestException(`Invalid rate on ${dateStr}`);
        }
        return rateDay.baseRate;
      }
    }

    if (roomType.defaultBaseRate.gt(0)) {
      return roomType.defaultBaseRate;
    }

    throw new BadRequestException(
      `No valid rate configured for room type ${roomType.id} on ${dateStr}`,
    );
  }

  private async createReservationWithRetryTx(
    tx: Prisma.TransactionClient,
    data: {
      tenantId: string;
      propertyId: string;
      checkInDate: Date;
      checkOutDate: Date;
      nights: number;
      currency: string;
      totalAmount: Prisma.Decimal;
      guestName: string;
      guestEmail: string | null;
      guestPhone: string | null;
      specialRequests: string | null;
    },
  ) {
    const maxAttempts = 3;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const code = this.generateReservationCode(data.checkInDate);
      await tx.$executeRawUnsafe(`SAVEPOINT res_code_sp_${attempt}`);
      try {
        const created = await tx.reservation.create({
          data: {
            reservationCode: code,
            tenantId: data.tenantId,
            propertyId: data.propertyId,
            source: 'DIRECT',
            status: 'CONFIRMED',
            checkInDate: data.checkInDate,
            checkOutDate: data.checkOutDate,
            nights: data.nights,
            currency: data.currency,
            totalAmount: data.totalAmount,
            guestName: data.guestName,
            guestEmail: data.guestEmail,
            guestPhone: data.guestPhone,
            specialRequests: data.specialRequests,
          },
        });
        await tx.$executeRawUnsafe(`RELEASE SAVEPOINT res_code_sp_${attempt}`);
        return created;
      } catch (err) {
        await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT res_code_sp_${attempt}`);
        const isPrismaP2002 =
          typeof err === 'object' &&
          err !== null &&
          'code' in err &&
          (err as { code?: string }).code === 'P2002';
        if (isPrismaP2002 && attempt < maxAttempts) {
          continue;
        }
        throw err;
      }
    }
    throw new ConflictException('Unable to generate unique reservation code');
  }

  private generateReservationCode(checkInDate: Date): string {
    const ymd = checkInDate.toISOString().slice(0, 10).replace(/-/g, '');
    const suffix = randomBytes(3).toString('hex').toUpperCase();
    return `MINT-${ymd}-${suffix}`;
  }

  private computeRequestHash(endpoint: string, payload: unknown): string {
    return createHash('sha256')
      .update(`${endpoint}:${JSON.stringify(payload)}`)
      .digest('hex');
  }

  private async assertPropertyAccessTx(
    db: Pick<PrismaService, 'property'>,
    tenant: TenantContext,
    propertyId: string,
  ) {
    const property = await db.property.findFirst({
      where: { id: propertyId, tenantId: tenant.tenantId },
      select: { id: true, currency: true, isActive: true },
    });
    if (!property) {
      throw new NotFoundException('Property not found');
    }
    if (!property.isActive) {
      throw new BadRequestException('Property is inactive');
    }

    const isTenantWideAdmin =
      tenant.role === UserRole.TENANT_OWNER || tenant.role === UserRole.HOTEL_ADMIN;
    if (!isTenantWideAdmin && !tenant.propertyIds.includes(propertyId)) {
      throw new ForbiddenException('You do not have access to this property');
    }
    return property;
  }

  private parseUtcDate(dateStr: string): Date {
    const parsed = new Date(`${dateStr}T00:00:00.000Z`);
    if (Number.isNaN(parsed.getTime())) {
      throw new BadRequestException(`Invalid date: ${dateStr}`);
    }
    return parsed;
  }

  private expandStayNights(checkInStr: string, checkOutStr: string): string[] {
    const checkIn = this.parseUtcDate(checkInStr);
    const checkOut = this.parseUtcDate(checkOutStr);
    if (checkOut <= checkIn) {
      throw new BadRequestException('checkOutDate must be strictly after checkInDate');
    }
    const nights = Math.floor((checkOut.getTime() - checkIn.getTime()) / 86400000);
    if (nights > this.maxStayNights) {
      throw new BadRequestException(`Stay length cannot exceed ${this.maxStayNights} nights`);
    }
    const result: string[] = [];
    for (let i = 0; i < nights; i++) {
      result.push(new Date(checkIn.getTime() + i * 86400000).toISOString().slice(0, 10));
    }
    return result;
  }

  private toSummary(r: LockedReservationRow): ReservationSummary {
    return {
      id: r.id,
      reservationCode: r.reservationCode,
      tenantId: r.tenantId,
      propertyId: r.propertyId,
      source: r.source as ReservationSource,
      externalReservationId: r.externalReservationId,
      status: r.status as ReservationStatus,
      checkInDate: r.checkInDate.toISOString().slice(0, 10),
      checkOutDate: r.checkOutDate.toISOString().slice(0, 10),
      nights: r.nights,
      currency: r.currency,
      totalAmount: Number(r.totalAmount),
      guestName: r.guestName,
      bookedAt: r.bookedAt.toISOString(),
      cancelledAt: r.cancelledAt ? r.cancelledAt.toISOString() : null,
      version: r.version,
    };
  }

  private toDetail(
    r: LockedReservationRow,
    rooms: Array<{
      id: string;
      tenantId: string;
      reservationId: string;
      roomTypeId: string;
      ratePlanId: string | null;
      quantity: number;
      adults: number;
      children: number;
      nightlyRatesJson: Prisma.JsonValue;
      subtotalAmount: Prisma.Decimal;
    }>,
    events: Array<{
      id: string;
      tenantId: string;
      reservationId: string | null;
      source: string;
      externalEventId: string;
      eventType: string;
      status: string;
      processedAt: Date | null;
      createdAt: Date;
    }>,
  ): ReservationDetail {
    return {
      ...this.toSummary(r),
      guestEmail: r.guestEmail,
      guestPhone: r.guestPhone,
      specialRequests: r.specialRequests,
      cancellationReason: r.cancellationReason,
      rooms: rooms.map((rm) => ({
        id: rm.id,
        tenantId: rm.tenantId,
        reservationId: rm.reservationId,
        roomTypeId: rm.roomTypeId,
        ratePlanId: rm.ratePlanId,
        quantity: rm.quantity,
        adults: rm.adults,
        children: rm.children,
        nightlyRates: rm.nightlyRatesJson as unknown as NightlyRateSnapshot[],
        subtotalAmount: Number(rm.subtotalAmount),
      })),
      events: events.map((ev) => ({
        id: ev.id,
        tenantId: ev.tenantId,
        reservationId: ev.reservationId,
        source: ev.source as ReservationSource,
        externalEventId: ev.externalEventId,
        eventType: ev.eventType as ReservationEventType,
        status: ev.status as ReservationEventStatus,
        processedAt: ev.processedAt ? ev.processedAt.toISOString() : null,
        createdAt: ev.createdAt.toISOString(),
      })),
    };
  }
}
