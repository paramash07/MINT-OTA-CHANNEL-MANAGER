import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Permission } from '@mint/shared';
import { Request } from 'express';
import { CurrentTenant } from '../auth/decorators/current-user.decorator';
import { RequirePermissions } from '../auth/decorators/permissions.decorator';
import { TenantContextGuard } from '../auth/guards/tenant-context.guard';
import { TenantContext } from '../auth/types/auth-request.types';
import {
  AdjustInventoryDto,
  BlockRoomsDto,
  BulkInventoryUpdateDto,
  InventoryCalendarQueryDto,
  InventoryHistoryQueryDto,
  StopSellUpdateDto,
  UpsertDailyInventoryDto,
} from './dto/inventory.dto';
import { InventoryService } from './inventory.service';

@ApiTags('Inventory')
@ApiBearerAuth()
@UseGuards(TenantContextGuard)
@Controller('properties/:propertyId/inventory')
export class InventoryController {
  constructor(private readonly inventoryService: InventoryService) {}

  @Get()
  @RequirePermissions(Permission.INVENTORY_READ)
  @ApiOperation({ summary: 'Get inventory calendar for a property and room type' })
  getCalendar(
    @CurrentTenant() tenant: TenantContext,
    @Param('propertyId', new ParseUUIDPipe()) propertyId: string,
    @Query() query: InventoryCalendarQueryDto,
  ) {
    return this.inventoryService.getCalendar(tenant, propertyId, query);
  }

  @Put('day')
  @RequirePermissions(Permission.INVENTORY_WRITE)
  @ApiHeader({ name: 'idempotency-key', required: false })
  @ApiOperation({ summary: 'Create or update a single day inventory record' })
  upsertDaily(
    @CurrentTenant() tenant: TenantContext,
    @Param('propertyId', new ParseUUIDPipe()) propertyId: string,
    @Body() dto: UpsertDailyInventoryDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() req: Request,
  ) {
    return this.inventoryService.upsertDaily(tenant, propertyId, dto, idempotencyKey, req.ip);
  }

  @Put('bulk')
  @RequirePermissions(Permission.INVENTORY_WRITE)
  @ApiHeader({ name: 'idempotency-key', required: false })
  @ApiOperation({ summary: 'Atomic bulk date-range inventory update' })
  bulkUpdate(
    @CurrentTenant() tenant: TenantContext,
    @Param('propertyId', new ParseUUIDPipe()) propertyId: string,
    @Body() dto: BulkInventoryUpdateDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() req: Request,
  ) {
    return this.inventoryService.bulkUpdate(tenant, propertyId, dto, idempotencyKey, req.ip);
  }

  @Post('adjust')
  @RequirePermissions(Permission.INVENTORY_WRITE)
  @ApiHeader({ name: 'idempotency-key', required: false })
  @ApiOperation({ summary: 'Atomic relative inventory adjustment with row locking' })
  adjustInventory(
    @CurrentTenant() tenant: TenantContext,
    @Param('propertyId', new ParseUUIDPipe()) propertyId: string,
    @Body() dto: AdjustInventoryDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() req: Request,
  ) {
    return this.inventoryService.adjustInventory(
      tenant,
      propertyId,
      dto,
      idempotencyKey,
      req.ip,
    );
  }

  @Post('block')
  @RequirePermissions(Permission.INVENTORY_WRITE)
  @ApiHeader({ name: 'idempotency-key', required: false })
  @ApiOperation({ summary: 'Block or release rooms across a date range' })
  blockOrRelease(
    @CurrentTenant() tenant: TenantContext,
    @Param('propertyId', new ParseUUIDPipe()) propertyId: string,
    @Body() dto: BlockRoomsDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() req: Request,
  ) {
    return this.inventoryService.blockOrReleaseRooms(
      tenant,
      propertyId,
      dto,
      idempotencyKey,
      req.ip,
    );
  }

  @Patch('stop-sell')
  @RequirePermissions(Permission.INVENTORY_WRITE)
  @ApiHeader({ name: 'idempotency-key', required: false })
  @ApiOperation({ summary: 'Toggle stop-sell across a date range' })
  updateStopSell(
    @CurrentTenant() tenant: TenantContext,
    @Param('propertyId', new ParseUUIDPipe()) propertyId: string,
    @Body() dto: StopSellUpdateDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() req: Request,
  ) {
    return this.inventoryService.updateStopSell(
      tenant,
      propertyId,
      dto,
      idempotencyKey,
      req.ip,
    );
  }

  @Get('history')
  @RequirePermissions(Permission.INVENTORY_READ)
  @ApiOperation({ summary: 'List paginated inventory audit history for a property' })
  getHistory(
    @CurrentTenant() tenant: TenantContext,
    @Param('propertyId', new ParseUUIDPipe()) propertyId: string,
    @Query() query: InventoryHistoryQueryDto,
  ) {
    return this.inventoryService.getHistory(tenant, propertyId, query);
  }
}

