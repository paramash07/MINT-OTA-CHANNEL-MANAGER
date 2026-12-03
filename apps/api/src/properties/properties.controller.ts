import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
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
  CreatePropertyDto,
  CreateRoomTypeDto,
  ListPropertiesQueryDto,
  ListRoomTypesQueryDto,
  UpdatePropertyDto,
  UpdateRoomTypeDto,
} from './dto/properties.dto';
import { PropertiesService } from './properties.service';

@ApiTags('Properties & Room Types')
@ApiBearerAuth()
@UseGuards(TenantContextGuard)
@Controller('properties')
export class PropertiesController {
  constructor(private readonly propertiesService: PropertiesService) {}

  @Get()
  @RequirePermissions(Permission.PROPERTIES_READ)
  @ApiOperation({ summary: 'List accessible properties with pagination & filtering' })
  listProperties(
    @CurrentTenant() tenant: TenantContext,
    @Query() query: ListPropertiesQueryDto,
  ) {
    return this.propertiesService.listProperties(tenant, query);
  }

  @Post()
  @RequirePermissions(Permission.PROPERTIES_WRITE)
  @ApiOperation({ summary: 'Create a property under the authenticated tenant' })
  createProperty(
    @CurrentTenant() tenant: TenantContext,
    @Body() dto: CreatePropertyDto,
    @Req() req: Request,
  ) {
    return this.propertiesService.createProperty(tenant, dto, req.ip);
  }

  @Get(':propertyId')
  @RequirePermissions(Permission.PROPERTIES_READ)
  @ApiOperation({ summary: 'Get a single property (tenant and UserPropertyAccess enforced)' })
  getProperty(
    @CurrentTenant() tenant: TenantContext,
    @Param('propertyId', new ParseUUIDPipe()) propertyId: string,
  ) {
    return this.propertiesService.getProperty(tenant, propertyId);
  }

  @Patch(':propertyId')
  @RequirePermissions(Permission.PROPERTIES_WRITE)
  @ApiOperation({ summary: 'Update a property (tenant and UserPropertyAccess enforced)' })
  updateProperty(
    @CurrentTenant() tenant: TenantContext,
    @Param('propertyId', new ParseUUIDPipe()) propertyId: string,
    @Body() dto: UpdatePropertyDto,
    @Req() req: Request,
  ) {
    return this.propertiesService.updateProperty(tenant, propertyId, dto, req.ip);
  }

  @Delete(':propertyId')
  @RequirePermissions(Permission.PROPERTIES_WRITE)
  @ApiOperation({ summary: 'Deactivate a property (tenant and UserPropertyAccess enforced)' })
  deactivateProperty(
    @CurrentTenant() tenant: TenantContext,
    @Param('propertyId', new ParseUUIDPipe()) propertyId: string,
    @Req() req: Request,
  ) {
    return this.propertiesService.deactivateProperty(tenant, propertyId, req.ip);
  }

  @Get(':propertyId/room-types')
  @RequirePermissions(Permission.ROOM_TYPES_READ)
  @ApiOperation({ summary: 'List room types for an accessible property' })
  listRoomTypes(
    @CurrentTenant() tenant: TenantContext,
    @Param('propertyId', new ParseUUIDPipe()) propertyId: string,
    @Query() query: ListRoomTypesQueryDto,
  ) {
    return this.propertiesService.listRoomTypes(tenant, propertyId, query);
  }

  @Post(':propertyId/room-types')
  @RequirePermissions(Permission.ROOM_TYPES_WRITE)
  @ApiOperation({ summary: 'Create a room type for an accessible property' })
  createRoomType(
    @CurrentTenant() tenant: TenantContext,
    @Param('propertyId', new ParseUUIDPipe()) propertyId: string,
    @Body() dto: CreateRoomTypeDto,
    @Req() req: Request,
  ) {
    return this.propertiesService.createRoomType(tenant, propertyId, dto, req.ip);
  }

  @Patch(':propertyId/room-types/:roomTypeId')
  @RequirePermissions(Permission.ROOM_TYPES_WRITE)
  @ApiOperation({ summary: 'Update a room type (tenant and property ownership enforced)' })
  updateRoomType(
    @CurrentTenant() tenant: TenantContext,
    @Param('propertyId', new ParseUUIDPipe()) propertyId: string,
    @Param('roomTypeId', new ParseUUIDPipe()) roomTypeId: string,
    @Body() dto: UpdateRoomTypeDto,
    @Req() req: Request,
  ) {
    return this.propertiesService.updateRoomType(tenant, propertyId, roomTypeId, dto, req.ip);
  }

  @Delete(':propertyId/room-types/:roomTypeId')
  @RequirePermissions(Permission.ROOM_TYPES_WRITE)
  @ApiOperation({ summary: 'Deactivate a room type (tenant and property ownership enforced)' })
  deactivateRoomType(
    @CurrentTenant() tenant: TenantContext,
    @Param('propertyId', new ParseUUIDPipe()) propertyId: string,
    @Param('roomTypeId', new ParseUUIDPipe()) roomTypeId: string,
    @Req() req: Request,
  ) {
    return this.propertiesService.deactivateRoomType(tenant, propertyId, roomTypeId, req.ip);
  }
}
