import { Body, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Patch, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { Permission, TenantStatus } from '@mint/shared';
import { IsEnum } from 'class-validator';
import { Request } from 'express';
import { AuditService } from '../audit/audit.service';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { RequirePermissions } from '../auth/decorators/permissions.decorator';
import { AuthenticatedUser } from '../auth/types/auth-request.types';
import { PrismaService } from '../prisma/prisma.service';

export class UpdateTenantStatusDto {
  @ApiProperty({ enum: TenantStatus })
  @IsEnum(TenantStatus)
  status!: TenantStatus;
}

@ApiTags('Master Admin')
@ApiBearerAuth()
@Controller('admin')
export class AdminController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  @Get('tenants')
  @RequirePermissions(Permission.PLATFORM_TENANTS_READ)
  @ApiOperation({ summary: 'List all hotel tenants (MINT Master Admin only)' })
  listTenants() {
    return this.prisma.tenant.findMany({
      select: {
        id: true,
        name: true,
        slug: true,
        status: true,
        tier: true,
        contactEmail: true,
        createdAt: true,
        _count: { select: { properties: true, users: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  @Patch('tenants/:id/status')
  @RequirePermissions(Permission.PLATFORM_TENANTS_WRITE)
  @ApiOperation({ summary: 'Update a tenant status (MINT Master Admin only)' })
  async updateTenantStatus(
    @CurrentUser() admin: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateTenantStatusDto,
    @Req() req: Request,
  ) {
    const existing = await this.prisma.tenant.findUnique({ where: { id }, select: { id: true, status: true } });
    if (!existing) {
      throw new NotFoundException('Tenant not found');
    }

    const updated = await this.prisma.tenant.update({
      where: { id },
      data: { status: dto.status },
      select: { id: true, name: true, status: true, tier: true },
    });

    await this.auditService.record({
      tenantId: id,
      actorUserId: admin.id,
      action: 'MASTER_ADMIN_TENANT_STATUS_CHANGED',
      resourceType: 'Tenant',
      resourceId: id,
      metadata: { previousStatus: existing.status, newStatus: dto.status },
      ipAddress: req.ip,
    });

    return updated;
  }

  @Get('audit-logs')
  @RequirePermissions(Permission.PLATFORM_AUDIT_READ)
  @ApiOperation({ summary: 'List platform-wide audit logs (MINT Master Admin only)' })
  listPlatformAuditLogs() {
    return this.auditService.listPlatform(100);
  }
}

