import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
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
  OtaPropertyMappingQueryDto,
  UpsertOtaPropertyMappingDto,
} from './dto/ota-property-mappings.dto';
import { OtaPropertyMappingsService } from './ota-property-mappings.service';

@ApiTags('OTA Property Mappings')
@ApiBearerAuth()
@UseGuards(TenantContextGuard)
@Controller('properties/:propertyId/ota')
export class OtaPropertyMappingsController {
  constructor(private readonly mappingsService: OtaPropertyMappingsService) {}

  @Get('property-mappings')
  @RequirePermissions(Permission.OTA_MAPPINGS_READ)
  listMappings(
    @CurrentTenant() tenant: TenantContext,
    @Param('propertyId', new ParseUUIDPipe()) propertyId: string,
    @Query() query: OtaPropertyMappingQueryDto,
  ) {
    return this.mappingsService.listMappings(tenant, propertyId, query);
  }

  @Get('accounts/:accountId/property-mapping')
  @RequirePermissions(Permission.OTA_MAPPINGS_READ)
  getMapping(
    @CurrentTenant() tenant: TenantContext,
    @Param('propertyId', new ParseUUIDPipe()) propertyId: string,
    @Param('accountId', new ParseUUIDPipe()) accountId: string,
  ) {
    return this.mappingsService.getMapping(tenant, propertyId, accountId);
  }

  @Put('accounts/:accountId/property-mapping')
  @RequirePermissions(Permission.OTA_MAPPINGS_WRITE)
  @ApiOperation({
    summary: 'Create or replace the external property identity for an OTA account',
  })
  upsertMapping(
    @CurrentTenant() tenant: TenantContext,
    @Param('propertyId', new ParseUUIDPipe()) propertyId: string,
    @Param('accountId', new ParseUUIDPipe()) accountId: string,
    @Body() dto: UpsertOtaPropertyMappingDto,
    @Req() req: Request,
  ) {
    return this.mappingsService.upsertMapping(
      tenant,
      propertyId,
      accountId,
      dto,
      req.ip,
    );
  }

  @Post('accounts/:accountId/property-mapping/activate')
  @RequirePermissions(Permission.OTA_MAPPINGS_WRITE)
  activate(
    @CurrentTenant() tenant: TenantContext,
    @Param('propertyId', new ParseUUIDPipe()) propertyId: string,
    @Param('accountId', new ParseUUIDPipe()) accountId: string,
    @Req() req: Request,
  ) {
    return this.mappingsService.setStatus(
      tenant,
      propertyId,
      accountId,
      'ACTIVE',
      req.ip,
    );
  }

  @Post('accounts/:accountId/property-mapping/deactivate')
  @RequirePermissions(Permission.OTA_MAPPINGS_WRITE)
  deactivate(
    @CurrentTenant() tenant: TenantContext,
    @Param('propertyId', new ParseUUIDPipe()) propertyId: string,
    @Param('accountId', new ParseUUIDPipe()) accountId: string,
    @Req() req: Request,
  ) {
    return this.mappingsService.setStatus(
      tenant,
      propertyId,
      accountId,
      'INACTIVE',
      req.ip,
    );
  }
}
