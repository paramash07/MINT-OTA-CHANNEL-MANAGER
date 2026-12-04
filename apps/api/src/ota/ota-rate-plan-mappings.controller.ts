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
  OtaAccountRatePlanMappingQueryDto,
  OtaRatePlanMappingQueryDto,
  UpsertOtaRatePlanMappingDto,
} from './dto/ota-rate-plan-mappings.dto';
import { OtaRatePlanMappingsService } from './ota-rate-plan-mappings.service';

const MAPPING_PATH =
  'accounts/:accountId/room-mappings/:roomTypeId/rate-plan-mappings/:ratePlanId';

@ApiTags('OTA Rate Plan Mappings')
@ApiBearerAuth()
@UseGuards(TenantContextGuard)
@Controller('properties/:propertyId/ota')
export class OtaRatePlanMappingsController {
  constructor(private readonly ratePlanMappingsService: OtaRatePlanMappingsService) {}

  @Get('rate-plan-mappings')
  @RequirePermissions(Permission.OTA_MAPPINGS_READ)
  listForProperty(
    @CurrentTenant() tenant: TenantContext,
    @Param('propertyId', new ParseUUIDPipe()) propertyId: string,
    @Query() query: OtaRatePlanMappingQueryDto,
  ) {
    return this.ratePlanMappingsService.listForProperty(tenant, propertyId, query);
  }

  @Get('accounts/:accountId/rate-plan-mappings')
  @RequirePermissions(Permission.OTA_MAPPINGS_READ)
  listForAccount(
    @CurrentTenant() tenant: TenantContext,
    @Param('propertyId', new ParseUUIDPipe()) propertyId: string,
    @Param('accountId', new ParseUUIDPipe()) accountId: string,
    @Query() query: OtaAccountRatePlanMappingQueryDto,
  ) {
    return this.ratePlanMappingsService.listForAccount(
      tenant,
      propertyId,
      accountId,
      query,
    );
  }

  @Get(MAPPING_PATH)
  @RequirePermissions(Permission.OTA_MAPPINGS_READ)
  getMapping(
    @CurrentTenant() tenant: TenantContext,
    @Param('propertyId', new ParseUUIDPipe()) propertyId: string,
    @Param('accountId', new ParseUUIDPipe()) accountId: string,
    @Param('roomTypeId', new ParseUUIDPipe()) roomTypeId: string,
    @Param('ratePlanId', new ParseUUIDPipe()) ratePlanId: string,
  ) {
    return this.ratePlanMappingsService.getMapping(
      tenant,
      propertyId,
      accountId,
      roomTypeId,
      ratePlanId,
    );
  }

  @Put(MAPPING_PATH)
  @RequirePermissions(Permission.OTA_MAPPINGS_WRITE)
  @ApiOperation({
    summary:
      'Create or replace the external rate-plan identity for a MINT room type + rate plan',
  })
  upsertMapping(
    @CurrentTenant() tenant: TenantContext,
    @Param('propertyId', new ParseUUIDPipe()) propertyId: string,
    @Param('accountId', new ParseUUIDPipe()) accountId: string,
    @Param('roomTypeId', new ParseUUIDPipe()) roomTypeId: string,
    @Param('ratePlanId', new ParseUUIDPipe()) ratePlanId: string,
    @Body() dto: UpsertOtaRatePlanMappingDto,
    @Req() req: Request,
  ) {
    return this.ratePlanMappingsService.upsertMapping(
      tenant,
      propertyId,
      accountId,
      roomTypeId,
      ratePlanId,
      dto,
      req.ip,
    );
  }

  @Post(`${MAPPING_PATH}/activate`)
  @RequirePermissions(Permission.OTA_MAPPINGS_WRITE)
  activate(
    @CurrentTenant() tenant: TenantContext,
    @Param('propertyId', new ParseUUIDPipe()) propertyId: string,
    @Param('accountId', new ParseUUIDPipe()) accountId: string,
    @Param('roomTypeId', new ParseUUIDPipe()) roomTypeId: string,
    @Param('ratePlanId', new ParseUUIDPipe()) ratePlanId: string,
    @Req() req: Request,
  ) {
    return this.ratePlanMappingsService.setStatus(
      tenant,
      propertyId,
      accountId,
      roomTypeId,
      ratePlanId,
      'ACTIVE',
      req.ip,
    );
  }

  @Post(`${MAPPING_PATH}/deactivate`)
  @RequirePermissions(Permission.OTA_MAPPINGS_WRITE)
  deactivate(
    @CurrentTenant() tenant: TenantContext,
    @Param('propertyId', new ParseUUIDPipe()) propertyId: string,
    @Param('accountId', new ParseUUIDPipe()) accountId: string,
    @Param('roomTypeId', new ParseUUIDPipe()) roomTypeId: string,
    @Param('ratePlanId', new ParseUUIDPipe()) ratePlanId: string,
    @Req() req: Request,
  ) {
    return this.ratePlanMappingsService.setStatus(
      tenant,
      propertyId,
      accountId,
      roomTypeId,
      ratePlanId,
      'INACTIVE',
      req.ip,
    );
  }
}
