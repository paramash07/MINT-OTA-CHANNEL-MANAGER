import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { UserRole } from '@mint/shared';
import { AuditService } from '../audit/audit.service';
import { TenantContext } from '../auth/types/auth-request.types';
import { PrismaService } from '../prisma/prisma.service';
import { SubscriptionsService } from '../subscriptions/subscriptions.service';
import {
  CreatePropertyDto,
  CreateRoomTypeDto,
  ListPropertiesQueryDto,
  ListRoomTypesQueryDto,
  UpdatePropertyDto,
  UpdateRoomTypeDto,
} from './dto/properties.dto';

@Injectable()
export class PropertiesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
    private readonly subscriptionsService: SubscriptionsService,
  ) {}

  async listProperties(tenant: TenantContext, query: ListPropertiesQueryDto = {}) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const isTenantWideAdmin =
      tenant.role === UserRole.TENANT_OWNER || tenant.role === UserRole.HOTEL_ADMIN;

    const where: Prisma.PropertyWhereInput = {
      tenantId: tenant.tenantId,
      ...(isTenantWideAdmin ? {} : { id: { in: tenant.propertyIds } }),
      ...(query.propertyType ? { propertyType: query.propertyType } : {}),
      ...(query.isActive !== undefined ? { isActive: query.isActive } : {}),
      ...(query.search
        ? {
            OR: [
              { name: { contains: query.search, mode: 'insensitive' } },
              { city: { contains: query.search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const [items, total] = await Promise.all([
      this.prisma.property.findMany({
        where,
        orderBy: { createdAt: 'asc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.property.count({ where }),
    ]);

    return { items, total, page, limit };
  }

  async createProperty(tenant: TenantContext, dto: CreatePropertyDto, ipAddress?: string) {
    await this.subscriptionsService.assertCanCreateProperty(tenant.tenantId);

    const created = await this.prisma.$transaction(async (tx) => {
      const property = await tx.property.create({
        data: {
          tenantId: tenant.tenantId,
          name: dto.name.trim(),
          propertyType: dto.propertyType,
          timezone: dto.timezone.trim(),
          currency: dto.currency.trim().toUpperCase(),
          countryCode: dto.countryCode.trim().toUpperCase(),
          city: dto.city.trim(),
          address: dto.address?.trim() || null,
          contactEmail: dto.contactEmail?.trim().toLowerCase() || null,
          contactPhone: dto.contactPhone?.trim() || null,
        },
      });

      await tx.userPropertyAccess.create({
        data: {
          tenantId: tenant.tenantId,
          userId: tenant.userId,
          propertyId: property.id,
        },
      });

      return property;
    });

    await this.auditService.record({
      tenantId: tenant.tenantId,
      actorUserId: tenant.userId,
      action: 'PROPERTY_CREATED',
      resourceType: 'Property',
      resourceId: created.id,
      ipAddress,
    });

    return created;
  }

  async getProperty(tenant: TenantContext, propertyId: string) {
    return this.assertPropertyAccess(tenant, propertyId);
  }

  async updateProperty(
    tenant: TenantContext,
    propertyId: string,
    dto: UpdatePropertyDto,
    ipAddress?: string,
  ) {
    await this.assertPropertyAccess(tenant, propertyId);

    const updated = await this.prisma.property.update({
      where: { id: propertyId },
      data: {
        ...(dto.name ? { name: dto.name.trim() } : {}),
        ...(dto.propertyType ? { propertyType: dto.propertyType } : {}),
        ...(dto.timezone ? { timezone: dto.timezone.trim() } : {}),
        ...(dto.currency ? { currency: dto.currency.trim().toUpperCase() } : {}),
        ...(dto.city ? { city: dto.city.trim() } : {}),
        ...(dto.address !== undefined ? { address: dto.address.trim() || null } : {}),
        ...(dto.contactEmail !== undefined
          ? { contactEmail: dto.contactEmail.trim().toLowerCase() || null }
          : {}),
        ...(dto.contactPhone !== undefined
          ? { contactPhone: dto.contactPhone.trim() || null }
          : {}),
        ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
      },
    });

    await this.auditService.record({
      tenantId: tenant.tenantId,
      actorUserId: tenant.userId,
      action: 'PROPERTY_UPDATED',
      resourceType: 'Property',
      resourceId: propertyId,
      ipAddress,
    });

    return updated;
  }

  async deactivateProperty(tenant: TenantContext, propertyId: string, ipAddress?: string) {
    await this.assertPropertyAccess(tenant, propertyId);

    const updated = await this.prisma.property.update({
      where: { id: propertyId },
      data: { isActive: false },
    });

    await this.auditService.record({
      tenantId: tenant.tenantId,
      actorUserId: tenant.userId,
      action: 'PROPERTY_DEACTIVATED',
      resourceType: 'Property',
      resourceId: propertyId,
      ipAddress,
    });

    return updated;
  }

  async listRoomTypes(
    tenant: TenantContext,
    propertyId: string,
    query: ListRoomTypesQueryDto = {},
  ) {
    await this.assertPropertyAccess(tenant, propertyId);
    const page = query.page ?? 1;
    const limit = query.limit ?? 50;

    const where: Prisma.RoomTypeWhereInput = {
      tenantId: tenant.tenantId,
      propertyId,
      ...(query.isActive !== undefined ? { isActive: query.isActive } : {}),
      ...(query.search
        ? {
            OR: [
              { name: { contains: query.search, mode: 'insensitive' } },
              { code: { contains: query.search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const [items, total] = await Promise.all([
      this.prisma.roomType.findMany({
        where,
        orderBy: { code: 'asc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.roomType.count({ where }),
    ]);

    return { items, total, page, limit };
  }

  async createRoomType(
    tenant: TenantContext,
    propertyId: string,
    dto: CreateRoomTypeDto,
    ipAddress?: string,
  ) {
    await this.assertPropertyAccess(tenant, propertyId);
    await this.subscriptionsService.assertCanCreateRoomType(tenant.tenantId);

    const code = dto.code.trim().toUpperCase();
    const existing = await this.prisma.roomType.findFirst({
      where: { propertyId, tenantId: tenant.tenantId, code },
      select: { id: true },
    });
    if (existing) {
      throw new ConflictException(`Room type code ${code} already exists for this property`);
    }

    const maxAdults = dto.maxAdults ?? 2;
    const maxChildren = dto.maxChildren ?? 1;
    const maxOccupancy = dto.maxOccupancy ?? maxAdults + maxChildren;

    const roomType = await this.prisma.roomType.create({
      data: {
        tenantId: tenant.tenantId,
        propertyId,
        code,
        name: dto.name.trim(),
        description: dto.description?.trim() || null,
        totalPhysicalRooms: dto.totalPhysicalRooms,
        baseOccupancy: dto.baseOccupancy ?? 2,
        maxOccupancy,
        maxAdults,
        maxChildren,
        defaultBaseRate: dto.defaultBaseRate,
      },
    });

    await this.auditService.record({
      tenantId: tenant.tenantId,
      actorUserId: tenant.userId,
      action: 'ROOM_TYPE_CREATED',
      resourceType: 'RoomType',
      resourceId: roomType.id,
      metadata: { propertyId, code },
      ipAddress,
    });

    return roomType;
  }

  async updateRoomType(
    tenant: TenantContext,
    propertyId: string,
    roomTypeId: string,
    dto: UpdateRoomTypeDto,
    ipAddress?: string,
  ) {
    await this.assertPropertyAccess(tenant, propertyId);

    const existing = await this.prisma.roomType.findFirst({
      where: { id: roomTypeId, propertyId, tenantId: tenant.tenantId },
      select: { id: true },
    });
    if (!existing) {
      throw new NotFoundException('Room type not found');
    }

    const updated = await this.prisma.roomType.update({
      where: { id: existing.id },
      data: {
        ...(dto.name ? { name: dto.name.trim() } : {}),
        ...(dto.description !== undefined
          ? { description: dto.description.trim() || null }
          : {}),
        ...(dto.totalPhysicalRooms !== undefined
          ? { totalPhysicalRooms: dto.totalPhysicalRooms }
          : {}),
        ...(dto.maxOccupancy !== undefined ? { maxOccupancy: dto.maxOccupancy } : {}),
        ...(dto.maxAdults !== undefined ? { maxAdults: dto.maxAdults } : {}),
        ...(dto.maxChildren !== undefined ? { maxChildren: dto.maxChildren } : {}),
        ...(dto.defaultBaseRate !== undefined ? { defaultBaseRate: dto.defaultBaseRate } : {}),
        ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
      },
    });

    await this.auditService.record({
      tenantId: tenant.tenantId,
      actorUserId: tenant.userId,
      action: 'ROOM_TYPE_UPDATED',
      resourceType: 'RoomType',
      resourceId: existing.id,
      metadata: { propertyId },
      ipAddress,
    });

    return updated;
  }

  async deactivateRoomType(
    tenant: TenantContext,
    propertyId: string,
    roomTypeId: string,
    ipAddress?: string,
  ) {
    await this.assertPropertyAccess(tenant, propertyId);

    const existing = await this.prisma.roomType.findFirst({
      where: { id: roomTypeId, propertyId, tenantId: tenant.tenantId },
      select: { id: true },
    });
    if (!existing) {
      throw new NotFoundException('Room type not found');
    }

    const updated = await this.prisma.roomType.update({
      where: { id: existing.id },
      data: { isActive: false },
    });

    await this.auditService.record({
      tenantId: tenant.tenantId,
      actorUserId: tenant.userId,
      action: 'ROOM_TYPE_DEACTIVATED',
      resourceType: 'RoomType',
      resourceId: existing.id,
      metadata: { propertyId },
      ipAddress,
    });

    return updated;
  }

  private async assertPropertyAccess(tenant: TenantContext, propertyId: string) {
    const property = await this.prisma.property.findFirst({
      where: { id: propertyId, tenantId: tenant.tenantId },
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
}
