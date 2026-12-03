import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { RateDayItem, UserRole } from '@mint/shared';
import { randomUUID } from 'crypto';
import { AuditService } from '../audit/audit.service';
import { TenantContext } from '../auth/types/auth-request.types';
import { PrismaService } from '../prisma/prisma.service';
import {
  BulkRateUpdateDto,
  CreateRatePlanDto,
  ListRatePlansQueryDto,
  RateCalendarQueryDto,
  RateHistoryQueryDto,
  UpdateRatePlanDto,
  UpsertDailyRateDto,
} from './dto/rates.dto';

interface LockedRateRow {
  id: string;
  rateDate: Date;
  baseRate: Prisma.Decimal;
  currency: string;
  minRate: Prisma.Decimal | null;
  maxRate: Prisma.Decimal | null;
  isActive: boolean;
  version: number;
}

@Injectable()
export class RatesService {
  private readonly maxRangeDays = 90;

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  async listRatePlans(
    tenant: TenantContext,
    propertyId: string,
    query: ListRatePlansQueryDto = {},
  ) {
    await this.assertPropertyAccess(tenant, propertyId);

    return this.prisma.ratePlan.findMany({
      where: {
        tenantId: tenant.tenantId,
        propertyId,
        ...(query.roomTypeId ? { roomTypeId: query.roomTypeId } : {}),
        ...(query.mealPlan ? { mealPlan: query.mealPlan } : {}),
        ...(query.isActive !== undefined ? { isActive: query.isActive } : {}),
      },
      orderBy: { code: 'asc' },
    });
  }

  async createRatePlan(
    tenant: TenantContext,
    propertyId: string,
    dto: CreateRatePlanDto,
    ipAddress?: string,
  ) {
    await this.assertPropertyAccess(tenant, propertyId);

    if (dto.roomTypeId) {
      const rt = await this.prisma.roomType.findFirst({
        where: { id: dto.roomTypeId, propertyId, tenantId: tenant.tenantId },
        select: { id: true },
      });
      if (!rt) {
        throw new NotFoundException('Room type not found for this property');
      }
    }

    const code = dto.code.trim().toUpperCase();
    const existing = await this.prisma.ratePlan.findFirst({
      where: { propertyId, tenantId: tenant.tenantId, code },
      select: { id: true },
    });
    if (existing) {
      throw new ConflictException(`Rate plan code ${code} already exists for this property`);
    }

    const created = await this.prisma.ratePlan.create({
      data: {
        tenantId: tenant.tenantId,
        propertyId,
        roomTypeId: dto.roomTypeId ?? null,
        code,
        name: dto.name.trim(),
        description: dto.description?.trim() || null,
        mealPlan: dto.mealPlan,
        isRefundable: dto.isRefundable ?? true,
      },
    });

    await this.auditService.record({
      tenantId: tenant.tenantId,
      actorUserId: tenant.userId,
      action: 'RATE_PLAN_CREATED',
      resourceType: 'RatePlan',
      resourceId: created.id,
      metadata: { propertyId, code, mealPlan: dto.mealPlan },
      ipAddress,
    });

    return created;
  }

  async updateRatePlan(
    tenant: TenantContext,
    propertyId: string,
    ratePlanId: string,
    dto: UpdateRatePlanDto,
    ipAddress?: string,
  ) {
    await this.assertPropertyAccess(tenant, propertyId);

    const existing = await this.prisma.ratePlan.findFirst({
      where: { id: ratePlanId, propertyId, tenantId: tenant.tenantId },
      select: { id: true },
    });
    if (!existing) {
      throw new NotFoundException('Rate plan not found');
    }

    const updated = await this.prisma.ratePlan.update({
      where: { id: existing.id },
      data: {
        ...(dto.name ? { name: dto.name.trim() } : {}),
        ...(dto.description !== undefined
          ? { description: dto.description.trim() || null }
          : {}),
        ...(dto.mealPlan ? { mealPlan: dto.mealPlan } : {}),
        ...(dto.isRefundable !== undefined ? { isRefundable: dto.isRefundable } : {}),
        ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
      },
    });

    await this.auditService.record({
      tenantId: tenant.tenantId,
      actorUserId: tenant.userId,
      action: 'RATE_PLAN_UPDATED',
      resourceType: 'RatePlan',
      resourceId: existing.id,
      metadata: { propertyId, isActive: dto.isActive },
      ipAddress,
    });

    return updated;
  }

  async getRateCalendar(
    tenant: TenantContext,
    propertyId: string,
    query: RateCalendarQueryDto,
  ): Promise<RateDayItem[]> {
    const { property, roomType, ratePlan } = await this.assertRateContext(
      tenant,
      propertyId,
      query.roomTypeId,
      query.ratePlanId,
    );
    const dates = this.expandDateRange(query.from, query.to);

    const rows = await this.prisma.rateDay.findMany({
      where: {
        tenantId: tenant.tenantId,
        propertyId,
        roomTypeId: roomType.id,
        ratePlanId: ratePlan.id,
        rateDate: {
          gte: this.parseUtcDate(query.from),
          lte: this.parseUtcDate(query.to),
        },
      },
      orderBy: { rateDate: 'asc' },
    });

    const byDate = new Map(rows.map((r) => [r.rateDate.toISOString().slice(0, 10), r]));
    const fallbackBase = Number(roomType.defaultBaseRate) > 0 ? Number(roomType.defaultBaseRate) : 1;

    return dates.map((dateStr) => {
      const existing = byDate.get(dateStr);
      if (existing) {
        return this.toItem(existing);
      }
      return {
        id: null,
        tenantId: tenant.tenantId,
        propertyId,
        roomTypeId: roomType.id,
        ratePlanId: ratePlan.id,
        rateDate: dateStr,
        baseRate: fallbackBase,
        currency: property.currency,
        minRate: null,
        maxRate: null,
        isActive: true,
        version: 1,
        isDefaulted: true,
      };
    });
  }

  async upsertDailyRate(
    tenant: TenantContext,
    propertyId: string,
    dto: UpsertDailyRateDto,
    idempotencyKey?: string,
    ipAddress?: string,
  ): Promise<RateDayItem> {
    const { property, roomType, ratePlan } = await this.assertRateContext(
      tenant,
      propertyId,
      dto.roomTypeId,
      dto.ratePlanId,
    );
    this.assertCurrency(dto.currency, property.currency);
    this.parseUtcDate(dto.rateDate);

    const result = await this.executeWithIdempotency(
      tenant.tenantId,
      'RATE_DAY_UPDATED',
      idempotencyKey,
      async (tx) => {
        const locked = await this.ensureAndLockRows(
          tx,
          tenant.tenantId,
          property,
          roomType,
          ratePlan.id,
          [dto.rateDate],
        );
        const row = locked[0];

        if (dto.expectedVersion !== undefined && row.version !== dto.expectedVersion) {
          throw new ConflictException(
            `Rate for ${dto.rateDate} was modified concurrently (expected version ${dto.expectedVersion}, actual ${row.version})`,
          );
        }

        const nextMin =
          dto.minRate !== undefined
            ? dto.minRate
            : row.minRate !== null
              ? Number(row.minRate)
              : null;
        const nextMax =
          dto.maxRate !== undefined
            ? dto.maxRate
            : row.maxRate !== null
              ? Number(row.maxRate)
              : null;

        this.validateRateBounds(dto.baseRate, nextMin, nextMax);

        const previousRate = Number(row.baseRate);
        const updated = await tx.rateDay.update({
          where: { id: row.id },
          data: {
            baseRate: dto.baseRate,
            minRate: nextMin,
            maxRate: nextMax,
            ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
            version: { increment: 1 },
          },
        });

        await tx.rateAuditLog.create({
          data: {
            tenantId: tenant.tenantId,
            propertyId,
            roomTypeId: roomType.id,
            ratePlanId: ratePlan.id,
            actorUserId: tenant.userId,
            rateDate: row.rateDate,
            previousRate,
            newRate: dto.baseRate,
            currency: property.currency,
            reason: dto.reason?.trim() || null,
          },
        });

        return this.toItem(updated);
      },
    );

    await this.auditService.record({
      tenantId: tenant.tenantId,
      actorUserId: tenant.userId,
      action: 'RATE_DAY_UPDATED',
      resourceType: 'RateDay',
      resourceId: result.id ?? ratePlan.id,
      metadata: {
        propertyId,
        roomTypeId: roomType.id,
        ratePlanId: ratePlan.id,
        rateDate: dto.rateDate,
        newRate: dto.baseRate,
        currency: property.currency,
      },
      ipAddress,
    });

    return result;
  }

  async bulkUpdateRates(
    tenant: TenantContext,
    propertyId: string,
    dto: BulkRateUpdateDto,
    idempotencyKey?: string,
    ipAddress?: string,
  ) {
    const { property, roomType, ratePlan } = await this.assertRateContext(
      tenant,
      propertyId,
      dto.roomTypeId,
      dto.ratePlanId,
    );
    this.assertCurrency(dto.currency, property.currency);
    const dates = this.expandDateRange(dto.fromDate, dto.toDate);

    // Pre-validate explicit bounds before opening transaction
    if (dto.minRate !== undefined || dto.maxRate !== undefined) {
      this.validateRateBounds(dto.baseRate, dto.minRate ?? null, dto.maxRate ?? null);
    } else if (dto.baseRate <= 0) {
      throw new BadRequestException('baseRate must be positive');
    }

    const result = await this.executeWithIdempotency(
      tenant.tenantId,
      'RATE_BULK_UPDATED',
      idempotencyKey,
      async (tx) => {
        const locked = await this.ensureAndLockRows(
          tx,
          tenant.tenantId,
          property,
          roomType,
          ratePlan.id,
          dates,
        );

        const updatedItems: RateDayItem[] = [];

        for (const row of locked) {
          const nextMin =
            dto.minRate !== undefined
              ? dto.minRate
              : row.minRate !== null
                ? Number(row.minRate)
                : null;
          const nextMax =
            dto.maxRate !== undefined
              ? dto.maxRate
              : row.maxRate !== null
                ? Number(row.maxRate)
                : null;

          this.validateRateBounds(dto.baseRate, nextMin, nextMax);

          const previousRate = Number(row.baseRate);
          const updated = await tx.rateDay.update({
            where: { id: row.id },
            data: {
              baseRate: dto.baseRate,
              minRate: nextMin,
              maxRate: nextMax,
              ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
              version: { increment: 1 },
            },
          });

          await tx.rateAuditLog.create({
            data: {
              tenantId: tenant.tenantId,
              propertyId,
              roomTypeId: roomType.id,
              ratePlanId: ratePlan.id,
              actorUserId: tenant.userId,
              rateDate: row.rateDate,
              previousRate,
              newRate: dto.baseRate,
              currency: property.currency,
              reason: dto.reason?.trim() || null,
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
      action: 'RATE_BULK_UPDATED',
      resourceType: 'RateDay',
      resourceId: ratePlan.id,
      metadata: {
        propertyId,
        roomTypeId: roomType.id,
        ratePlanId: ratePlan.id,
        fromDate: dto.fromDate,
        toDate: dto.toDate,
        newRate: dto.baseRate,
        currency: property.currency,
      },
      ipAddress,
    });

    return result;
  }

  async getRateHistory(
    tenant: TenantContext,
    propertyId: string,
    query: RateHistoryQueryDto,
  ) {
    await this.assertPropertyAccess(tenant, propertyId);
    const page = query.page ?? 1;
    const limit = query.limit ?? 25;

    const where: Prisma.RateAuditLogWhereInput = {
      tenantId: tenant.tenantId,
      propertyId,
      ...(query.roomTypeId ? { roomTypeId: query.roomTypeId } : {}),
      ...(query.ratePlanId ? { ratePlanId: query.ratePlanId } : {}),
    };

    const [rows, total] = await Promise.all([
      this.prisma.rateAuditLog.findMany({
        where,
        include: {
          actor: { select: { id: true, fullName: true, email: true } },
        },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.rateAuditLog.count({ where }),
    ]);

    return {
      items: rows.map((r) => ({
        id: r.id,
        tenantId: r.tenantId,
        propertyId: r.propertyId,
        roomTypeId: r.roomTypeId,
        ratePlanId: r.ratePlanId,
        actorUserId: r.actorUserId,
        actorName: r.actor?.fullName ?? null,
        rateDate: r.rateDate.toISOString().slice(0, 10),
        previousRate: r.previousRate !== null ? Number(r.previousRate) : null,
        newRate: Number(r.newRate),
        currency: r.currency,
        reason: r.reason,
        createdAt: r.createdAt.toISOString(),
      })),
      total,
      page,
      limit,
    };
  }

  validateRateBounds(baseRate: number, minRate: number | null, maxRate: number | null): void {
    if (baseRate <= 0) {
      throw new BadRequestException('baseRate must be greater than 0');
    }
    if (minRate !== null && minRate <= 0) {
      throw new BadRequestException('minRate must be greater than 0');
    }
    if (maxRate !== null && maxRate <= 0) {
      throw new BadRequestException('maxRate must be greater than 0');
    }
    if (minRate !== null && maxRate !== null && maxRate < minRate) {
      throw new BadRequestException('maxRate cannot be less than minRate');
    }
    if (minRate !== null && baseRate < minRate) {
      throw new BadRequestException(`baseRate (${baseRate}) cannot be below minRate (${minRate})`);
    }
    if (maxRate !== null && baseRate > maxRate) {
      throw new BadRequestException(`baseRate (${baseRate}) cannot exceed maxRate (${maxRate})`);
    }
  }

  private assertCurrency(supplied: string | undefined, propertyCurrency: string): void {
    if (supplied && supplied.trim().toUpperCase() !== propertyCurrency.toUpperCase()) {
      throw new BadRequestException(
        `Currency mismatch: property currency is ${propertyCurrency}`,
      );
    }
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
          const existing = await tx.rateIdempotencyKey.findUnique({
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
          await tx.rateIdempotencyKey.create({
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
    property: { id: string; currency: string },
    roomType: { id: string; defaultBaseRate: Prisma.Decimal },
    ratePlanId: string,
    dates: string[],
  ): Promise<LockedRateRow[]> {
    const initialBase =
      Number(roomType.defaultBaseRate) > 0 ? Number(roomType.defaultBaseRate) : 1;

    for (const d of dates) {
      await tx.$executeRaw`
        INSERT INTO "rate_days" (
          "id", "tenantId", "propertyId", "roomTypeId", "ratePlanId", "rateDate",
          "baseRate", "currency", "isActive", "version", "createdAt", "updatedAt"
        )
        VALUES (
          ${randomUUID()}::uuid, ${tenantId}::uuid, ${property.id}::uuid,
          ${roomType.id}::uuid, ${ratePlanId}::uuid, ${d}::date,
          ${initialBase}::decimal(12,2), ${property.currency}, true, 1, NOW(), NOW()
        )
        ON CONFLICT ("tenantId", "propertyId", "roomTypeId", "ratePlanId", "rateDate") DO NOTHING
      `;
    }

    const fromDate = dates[0];
    const toDate = dates[dates.length - 1];

    return tx.$queryRaw<LockedRateRow[]>`
      SELECT
        "id",
        "rateDate",
        "baseRate",
        "currency",
        "minRate",
        "maxRate",
        "isActive",
        "version"
      FROM "rate_days"
      WHERE "tenantId" = ${tenantId}::uuid
        AND "propertyId" = ${property.id}::uuid
        AND "roomTypeId" = ${roomType.id}::uuid
        AND "ratePlanId" = ${ratePlanId}::uuid
        AND "rateDate" >= ${fromDate}::date
        AND "rateDate" <= ${toDate}::date
      ORDER BY "rateDate" ASC
      FOR UPDATE
    `;
  }

  private async assertPropertyAccess(tenant: TenantContext, propertyId: string) {
    const property = await this.prisma.property.findFirst({
      where: { id: propertyId, tenantId: tenant.tenantId },
      select: { id: true, tenantId: true, currency: true },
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

  private async assertRateContext(
    tenant: TenantContext,
    propertyId: string,
    roomTypeId: string,
    ratePlanId: string,
  ) {
    const property = await this.assertPropertyAccess(tenant, propertyId);

    const [roomType, ratePlan] = await Promise.all([
      this.prisma.roomType.findFirst({
        where: { id: roomTypeId, propertyId, tenantId: tenant.tenantId },
        select: { id: true, defaultBaseRate: true },
      }),
      this.prisma.ratePlan.findFirst({
        where: { id: ratePlanId, propertyId, tenantId: tenant.tenantId },
        select: { id: true, roomTypeId: true, isActive: true },
      }),
    ]);

    if (!roomType) {
      throw new NotFoundException('Room type not found');
    }
    if (!ratePlan) {
      throw new NotFoundException('Rate plan not found');
    }
    if (ratePlan.roomTypeId && ratePlan.roomTypeId !== roomType.id) {
      throw new BadRequestException('Rate plan is not associated with the selected room type');
    }

    return { property, roomType, ratePlan };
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
    ratePlanId: string;
    rateDate: Date;
    baseRate: Prisma.Decimal;
    currency: string;
    minRate: Prisma.Decimal | null;
    maxRate: Prisma.Decimal | null;
    isActive: boolean;
    version: number;
  }): RateDayItem {
    return {
      id: row.id,
      tenantId: row.tenantId,
      propertyId: row.propertyId,
      roomTypeId: row.roomTypeId,
      ratePlanId: row.ratePlanId,
      rateDate: row.rateDate.toISOString().slice(0, 10),
      baseRate: Number(row.baseRate),
      currency: row.currency,
      minRate: row.minRate !== null ? Number(row.minRate) : null,
      maxRate: row.maxRate !== null ? Number(row.maxRate) : null,
      isActive: row.isActive,
      version: row.version,
      isDefaulted: false,
    };
  }
}

