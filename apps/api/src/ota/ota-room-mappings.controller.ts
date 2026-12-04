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
  OtaAccountRoomMappingQueryDto,
  OtaRoomMappingQueryDto,
  UpsertOtaRoomMappingDto,
} from './dto/ota-room-mappings.dto';
import { OtaRoomMappingsService } from './ota-room-mappings.service';

@ApiTags('OTA Room Mappings')
@ApiBearerAuth()
@UseGuards(TenantContextGuard)
@Controller('properties/:propertyId/ota')
export class OtaRoomMappingsController {
  constructor(private readonly roomMappingsService: OtaRoomMappingsService) {}

  @Get('room-mappings')
  @RequirePermissions(Permission.OTA_MAPPINGS_READ)
  listForProperty(
    @CurrentTenant() tenant: TenantContext,
    @Param('propertyId', new ParseUUIDPipe()) propertyId: string,
    @Query() query: OtaRoomMappingQueryDto,
  ) {
    return this.roomMappingsService.listForProperty(tenant, propertyId, query);
  }

  @Get('accounts/:accountId/room-mappings')
  @RequirePermissions(Permission.OTA_MAPPINGS_READ)
  listForAccount(
    @CurrentTenant() tenant: TenantContext,
    @Param('propertyId', new ParseUUIDPipe()) propertyId: string,
    @Param('accountId', new ParseUUIDPipe()) accountId: string,
    @Query() query: OtaAccountRoomMappingQueryDto,
  ) {
    return this.roomMappingsService.listForAccount(
      tenant,
      propertyId,
      accountId,
      query,
    );
  }

  @Get('accounts/:accountId/room-mappings/:roomTypeId')
  @RequirePermissions(Permission.OTA_MAPPINGS_READ)
  getMapping(
    @CurrentTenant() tenant: TenantContext,
    @Param('propertyId', new ParseUUIDPipe()) propertyId: string,
    @Param('accountId', new ParseUUIDPipe()) accountId: string,
    @Param('roomTypeId', new ParseUUIDPipe()) roomTypeId: string,
  ) {
    return this.roomMappingsService.getMapping(
      tenant,
      propertyId,
      accountId,
      roomTypeId,
    );
  }

  @Put('accounts/:accountId/room-mappings/:roomTypeId')
  @RequirePermissions(Permission.OTA_MAPPINGS_WRITE)
  @ApiOperation({
    summary: 'Create or replace the external room identity for a MINT room type',
  })
  upsertMapping(
    @CurrentTenant() tenant: TenantContext,
    @Param('propertyId', new ParseUUIDPipe()) propertyId: string,
    @Param('accountId', new ParseUUIDPipe()) accountId: string,
    @Param('roomTypeId', new ParseUUIDPipe()) roomTypeId: string,
    @Body() dto: UpsertOtaRoomMappingDto,
    @Req() req: Request,
  ) {
    return this.roomMappingsService.upsertMapping(
      tenant,
      propertyId,
      accountId,
      roomTypeId,
      dto,
      req.ip,
    );
  }

  @Post('accounts/:accountId/room-mappings/:roomTypeId/activate')
  @RequirePermissions(Permission.OTA_MAPPINGS_WRITE)
  activate(
    @CurrentTenant() tenant: TenantContext,
    @Param('propertyId', new ParseUUIDPipe()) propertyId: string,
    @Param('accountId', new ParseUUIDPipe()) accountId: string,
    @Param('roomTypeId', new ParseUUIDPipe()) roomTypeId: string,
    @Req() req: Request,
  ) {
    return this.roomMappingsService.setStatus(
      tenant,
      propertyId,
      accountId,
      roomTypeId,
      'ACTIVE',
      req.ip,
    );
  }

  @Post('accounts/:accountId/room-mappings/:roomTypeId/deactivate')
  @RequirePermissions(Permission.OTA_MAPPINGS_WRITE)
  deactivate(
    @CurrentTenant() tenant: TenantContext,
    @Param('propertyId', new ParseUUIDPipe()) propertyId: string,
    @Param('accountId', new ParseUUIDPipe()) accountId: string,
    @Param('roomTypeId', new ParseUUIDPipe()) roomTypeId: string,
    @Req() req: Request,
  ) {
    return this.roomMappingsService.setStatus(
      tenant,
      propertyId,
      accountId,
      roomTypeId,
      'INACTIVE',
      req.ip,
    );
  }
}
