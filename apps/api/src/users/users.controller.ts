import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Permission } from '@mint/shared';
import { Request } from 'express';
import { AuditService } from '../audit/audit.service';
import { CurrentTenant } from '../auth/decorators/current-user.decorator';
import { RequirePermissions } from '../auth/decorators/permissions.decorator';
import { TenantContextGuard } from '../auth/guards/tenant-context.guard';
import { TenantContext } from '../auth/types/auth-request.types';
import { CreateTenantUserDto, UpdateUserAccessDto } from './dto/users.dto';
import { UsersService } from './users.service';

@ApiTags('Users')
@ApiBearerAuth()
@UseGuards(TenantContextGuard)
@Controller('users')
export class UsersController {
  constructor(
    private readonly usersService: UsersService,
    private readonly auditService: AuditService,
  ) {}

  @Get()
  @RequirePermissions(Permission.USERS_READ)
  @ApiOperation({ summary: 'List users within the authenticated tenant' })
  listUsers(@CurrentTenant() tenant: TenantContext) {
    return this.usersService.listUsers(tenant);
  }

  @Post()
  @RequirePermissions(Permission.USERS_WRITE)
  @ApiOperation({ summary: 'Create a user within the authenticated tenant' })
  createUser(
    @CurrentTenant() tenant: TenantContext,
    @Body() dto: CreateTenantUserDto,
    @Req() req: Request,
  ) {
    return this.usersService.createUser(tenant, dto, req.ip);
  }

  @Patch(':id/access')
  @RequirePermissions(Permission.USERS_WRITE)
  @ApiOperation({ summary: 'Update user role, active status, and property access' })
  updateAccess(
    @CurrentTenant() tenant: TenantContext,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateUserAccessDto,
    @Req() req: Request,
  ) {
    return this.usersService.updateUserAccess(tenant, id, dto, req.ip);
  }

  @Get('audit-logs')
  @RequirePermissions(Permission.AUDIT_READ)
  @ApiOperation({ summary: 'List tenant-scoped audit logs' })
  listAuditLogs(@CurrentTenant() tenant: TenantContext) {
    return this.auditService.listForTenant(tenant.tenantId);
  }
}

