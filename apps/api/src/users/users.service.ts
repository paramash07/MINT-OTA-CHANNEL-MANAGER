import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { UserRole } from '@mint/shared';
import { AuditService } from '../audit/audit.service';
import { PasswordService } from '../auth/password.service';
import { TenantContext } from '../auth/types/auth-request.types';
import { PrismaService } from '../prisma/prisma.service';
import { CreateTenantUserDto, UpdateUserAccessDto } from './dto/users.dto';

@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly passwordService: PasswordService,
    private readonly auditService: AuditService,
  ) {}

  async listUsers(tenant: TenantContext) {
    return this.prisma.user.findMany({
      where: { tenantId: tenant.tenantId },
      select: {
        id: true,
        tenantId: true,
        email: true,
        fullName: true,
        role: true,
        isActive: true,
        lastLoginAt: true,
        createdAt: true,
        propertyAccess: { select: { propertyId: true } },
      },
      orderBy: { createdAt: 'asc' },
    });
  }

  async createUser(tenant: TenantContext, dto: CreateTenantUserDto, ipAddress?: string) {
    if (dto.role === UserRole.MINT_MASTER_ADMIN) {
      throw new ForbiddenException('Cannot assign platform Master Admin role inside a tenant');
    }

    const email = dto.email.trim().toLowerCase();
    const existing = await this.prisma.user.findUnique({ where: { email }, select: { id: true } });
    if (existing) {
      throw new ConflictException('A user with this email cannot be created');
    }

    const propertyIds = dto.propertyIds ?? [];
    await this.assertPropertiesBelongToTenant(tenant.tenantId, propertyIds);

    const passwordHash = await this.passwordService.hashPassword(dto.password);

    const created = await this.prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: {
          tenantId: tenant.tenantId,
          email,
          fullName: dto.fullName.trim(),
          passwordHash,
          role: dto.role,
          isActive: true,
        },
        select: {
          id: true,
          tenantId: true,
          email: true,
          fullName: true,
          role: true,
          isActive: true,
          createdAt: true,
        },
      });

      if (propertyIds.length > 0) {
        await tx.userPropertyAccess.createMany({
          data: propertyIds.map((propertyId) => ({
            tenantId: tenant.tenantId,
            userId: user.id,
            propertyId,
          })),
        });
      }

      return user;
    });

    await this.auditService.record({
      tenantId: tenant.tenantId,
      actorUserId: tenant.userId,
      action: 'USER_CREATED',
      resourceType: 'User',
      resourceId: created.id,
      metadata: { role: created.role, propertyIds },
      ipAddress,
    });

    return { ...created, propertyIds };
  }

  async updateUserAccess(
    tenant: TenantContext,
    targetUserId: string,
    dto: UpdateUserAccessDto,
    ipAddress?: string,
  ) {
    if (dto.role === UserRole.MINT_MASTER_ADMIN) {
      throw new ForbiddenException('Cannot assign platform Master Admin role inside a tenant');
    }

    const target = await this.prisma.user.findFirst({
      where: { id: targetUserId, tenantId: tenant.tenantId },
      select: { id: true, role: true },
    });

    if (!target) {
      throw new NotFoundException('User not found');
    }

    if (dto.propertyIds) {
      await this.assertPropertiesBelongToTenant(tenant.tenantId, dto.propertyIds);
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const user = await tx.user.update({
        where: { id: target.id },
        data: {
          ...(dto.role ? { role: dto.role } : {}),
          ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
        },
        select: {
          id: true,
          tenantId: true,
          email: true,
          fullName: true,
          role: true,
          isActive: true,
        },
      });

      if (dto.propertyIds) {
        await tx.userPropertyAccess.deleteMany({
          where: { userId: target.id, tenantId: tenant.tenantId },
        });
        if (dto.propertyIds.length > 0) {
          await tx.userPropertyAccess.createMany({
            data: dto.propertyIds.map((propertyId) => ({
              tenantId: tenant.tenantId,
              userId: target.id,
              propertyId,
            })),
          });
        }
      }

      return user;
    });

    await this.auditService.record({
      tenantId: tenant.tenantId,
      actorUserId: tenant.userId,
      action: 'USER_ACCESS_UPDATED',
      resourceType: 'User',
      resourceId: target.id,
      metadata: {
        role: dto.role,
        isActive: dto.isActive,
        propertyIds: dto.propertyIds,
      },
      ipAddress,
    });

    return updated;
  }

  private async assertPropertiesBelongToTenant(
    tenantId: string,
    propertyIds: string[],
  ): Promise<void> {
    if (propertyIds.length === 0) {
      return;
    }
    const uniqueIds = [...new Set(propertyIds)];
    const count = await this.prisma.property.count({
      where: { tenantId, id: { in: uniqueIds } },
    });
    if (count !== uniqueIds.length) {
      throw new BadRequestException('One or more properties do not belong to this tenant');
    }
  }
}

