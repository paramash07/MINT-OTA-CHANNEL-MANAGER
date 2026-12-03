import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Permission } from '@mint/shared';
import { Request } from 'express';
import { CurrentTenant } from '../auth/decorators/current-user.decorator';
import { RequirePermissions } from '../auth/decorators/permissions.decorator';
import { TenantContextGuard } from '../auth/guards/tenant-context.guard';
import { TenantContext } from '../auth/types/auth-request.types';
import {
  CreateOtaChannelAccountDto,
  SetOtaAccountActiveDto,
  UpdateOtaChannelAccountDto,
  UpdateOtaCredentialsDto,
} from './dto/ota-accounts.dto';
import { OtaAccountsService } from './ota-accounts.service';

@ApiTags('OTA Channel Accounts')
@ApiBearerAuth()
@UseGuards(TenantContextGuard)
@Controller('properties/:propertyId/ota')
export class OtaAccountsController {
  constructor(private readonly accountsService: OtaAccountsService) {}

  @Get('providers')
  @RequirePermissions(Permission.OTA_ACCOUNTS_READ)
  listProviders(
    @CurrentTenant() tenant: TenantContext,
    @Param('propertyId', new ParseUUIDPipe()) propertyId: string,
  ) {
    return this.accountsService.listProviders(tenant, propertyId);
  }

  @Get('accounts')
  @RequirePermissions(Permission.OTA_ACCOUNTS_READ)
  listAccounts(
    @CurrentTenant() tenant: TenantContext,
    @Param('propertyId', new ParseUUIDPipe()) propertyId: string,
  ) {
    return this.accountsService.listAccounts(tenant, propertyId);
  }

  @Post('accounts')
  @RequirePermissions(Permission.OTA_ACCOUNTS_WRITE)
  createAccount(
    @CurrentTenant() tenant: TenantContext,
    @Param('propertyId', new ParseUUIDPipe()) propertyId: string,
    @Body() dto: CreateOtaChannelAccountDto,
    @Req() req: Request,
  ) {
    return this.accountsService.createAccount(tenant, propertyId, dto, req.ip);
  }

  @Get('accounts/:accountId')
  @RequirePermissions(Permission.OTA_ACCOUNTS_READ)
  getAccount(
    @CurrentTenant() tenant: TenantContext,
    @Param('propertyId', new ParseUUIDPipe()) propertyId: string,
    @Param('accountId', new ParseUUIDPipe()) accountId: string,
  ) {
    return this.accountsService.getAccount(tenant, propertyId, accountId);
  }

  @Patch('accounts/:accountId')
  @RequirePermissions(Permission.OTA_ACCOUNTS_WRITE)
  updateAccount(
    @CurrentTenant() tenant: TenantContext,
    @Param('propertyId', new ParseUUIDPipe()) propertyId: string,
    @Param('accountId', new ParseUUIDPipe()) accountId: string,
    @Body() dto: UpdateOtaChannelAccountDto,
    @Req() req: Request,
  ) {
    return this.accountsService.updateAccount(
      tenant,
      propertyId,
      accountId,
      dto,
      req.ip,
    );
  }

  @Put('accounts/:accountId/credentials')
  @RequirePermissions(Permission.OTA_ACCOUNTS_WRITE)
  updateCredentials(
    @CurrentTenant() tenant: TenantContext,
    @Param('propertyId', new ParseUUIDPipe()) propertyId: string,
    @Param('accountId', new ParseUUIDPipe()) accountId: string,
    @Body() dto: UpdateOtaCredentialsDto,
    @Req() req: Request,
  ) {
    return this.accountsService.updateCredentials(
      tenant,
      propertyId,
      accountId,
      dto,
      req.ip,
    );
  }

  @Post('accounts/:accountId/credentials/rotate')
  @RequirePermissions(Permission.OTA_ACCOUNTS_WRITE)
  @ApiOperation({ summary: 'Re-encrypt existing credentials using the active key version' })
  rotateCredentials(
    @CurrentTenant() tenant: TenantContext,
    @Param('propertyId', new ParseUUIDPipe()) propertyId: string,
    @Param('accountId', new ParseUUIDPipe()) accountId: string,
    @Req() req: Request,
  ) {
    return this.accountsService.rotateCredentials(
      tenant,
      propertyId,
      accountId,
      req.ip,
    );
  }

  @Post('accounts/:accountId/active')
  @RequirePermissions(Permission.OTA_ACCOUNTS_WRITE)
  setActive(
    @CurrentTenant() tenant: TenantContext,
    @Param('propertyId', new ParseUUIDPipe()) propertyId: string,
    @Param('accountId', new ParseUUIDPipe()) accountId: string,
    @Body() dto: SetOtaAccountActiveDto,
    @Req() req: Request,
  ) {
    return this.accountsService.setActive(
      tenant,
      propertyId,
      accountId,
      dto.active,
      req.ip,
    );
  }

  @Post('accounts/:accountId/activate')
  @RequirePermissions(Permission.OTA_ACCOUNTS_WRITE)
  activate(
    @CurrentTenant() tenant: TenantContext,
    @Param('propertyId', new ParseUUIDPipe()) propertyId: string,
    @Param('accountId', new ParseUUIDPipe()) accountId: string,
    @Req() req: Request,
  ) {
    return this.accountsService.setActive(
      tenant,
      propertyId,
      accountId,
      true,
      req.ip,
    );
  }

  @Post('accounts/:accountId/deactivate')
  @RequirePermissions(Permission.OTA_ACCOUNTS_WRITE)
  deactivate(
    @CurrentTenant() tenant: TenantContext,
    @Param('propertyId', new ParseUUIDPipe()) propertyId: string,
    @Param('accountId', new ParseUUIDPipe()) accountId: string,
    @Req() req: Request,
  ) {
    return this.accountsService.setActive(
      tenant,
      propertyId,
      accountId,
      false,
      req.ip,
    );
  }

  @Post('accounts/:accountId/disconnect')
  @RequirePermissions(Permission.OTA_ACCOUNTS_WRITE)
  disconnect(
    @CurrentTenant() tenant: TenantContext,
    @Param('propertyId', new ParseUUIDPipe()) propertyId: string,
    @Param('accountId', new ParseUUIDPipe()) accountId: string,
    @Req() req: Request,
  ) {
    return this.accountsService.disconnect(
      tenant,
      propertyId,
      accountId,
      req.ip,
    );
  }
}
