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
  BulkRateUpdateDto,
  CreateRatePlanDto,
  ListRatePlansQueryDto,
  RateCalendarQueryDto,
  RateHistoryQueryDto,
  UpdateRatePlanDto,
  UpsertDailyRateDto,
} from './dto/rates.dto';
import { RatesService } from './rates.service';

@ApiTags('Rates & Rate Plans')
@ApiBearerAuth()
@UseGuards(TenantContextGuard)
@Controller('properties/:propertyId')
export class RatesController {
  constructor(private readonly ratesService: RatesService) {}

  @Get('rate-plans')
  @RequirePermissions(Permission.RATES_READ)
  @ApiOperation({ summary: 'List rate plans for a property' })
  listRatePlans(
    @CurrentTenant() tenant: TenantContext,
    @Param('propertyId', new ParseUUIDPipe()) propertyId: string,
    @Query() query: ListRatePlansQueryDto,
  ) {
    return this.ratesService.listRatePlans(tenant, propertyId, query);
  }

  @Post('rate-plans')
  @RequirePermissions(Permission.RATES_WRITE)
  @ApiOperation({ summary: 'Create a rate plan for a property' })
  createRatePlan(
    @CurrentTenant() tenant: TenantContext,
    @Param('propertyId', new ParseUUIDPipe()) propertyId: string,
    @Body() dto: CreateRatePlanDto,
    @Req() req: Request,
  ) {
    return this.ratesService.createRatePlan(tenant, propertyId, dto, req.ip);
  }

  @Patch('rate-plans/:ratePlanId')
  @RequirePermissions(Permission.RATES_WRITE)
  @ApiOperation({ summary: 'Update or activate/deactivate a rate plan' })
  updateRatePlan(
    @CurrentTenant() tenant: TenantContext,
    @Param('propertyId', new ParseUUIDPipe()) propertyId: string,
    @Param('ratePlanId', new ParseUUIDPipe()) ratePlanId: string,
    @Body() dto: UpdateRatePlanDto,
    @Req() req: Request,
  ) {
    return this.ratesService.updateRatePlan(tenant, propertyId, ratePlanId, dto, req.ip);
  }

  @Get('rates')
  @RequirePermissions(Permission.RATES_READ)
  @ApiOperation({ summary: 'Get daily rate calendar for a room type and rate plan' })
  getRateCalendar(
    @CurrentTenant() tenant: TenantContext,
    @Param('propertyId', new ParseUUIDPipe()) propertyId: string,
    @Query() query: RateCalendarQueryDto,
  ) {
    return this.ratesService.getRateCalendar(tenant, propertyId, query);
  }

  @Put('rates/day')
  @RequirePermissions(Permission.RATES_WRITE)
  @ApiHeader({ name: 'idempotency-key', required: false })
  @ApiOperation({ summary: 'Update a single date rate with optimistic concurrency & bounds' })
  upsertDailyRate(
    @CurrentTenant() tenant: TenantContext,
    @Param('propertyId', new ParseUUIDPipe()) propertyId: string,
    @Body() dto: UpsertDailyRateDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() req: Request,
  ) {
    return this.ratesService.upsertDailyRate(
      tenant,
      propertyId,
      dto,
      idempotencyKey,
      req.ip,
    );
  }

  @Put('rates/bulk')
  @RequirePermissions(Permission.RATES_WRITE)
  @ApiHeader({ name: 'idempotency-key', required: false })
  @ApiOperation({ summary: 'Atomic bulk date-range rate update' })
  bulkUpdateRates(
    @CurrentTenant() tenant: TenantContext,
    @Param('propertyId', new ParseUUIDPipe()) propertyId: string,
    @Body() dto: BulkRateUpdateDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() req: Request,
  ) {
    return this.ratesService.bulkUpdateRates(
      tenant,
      propertyId,
      dto,
      idempotencyKey,
      req.ip,
    );
  }

  @Get('rates/history')
  @RequirePermissions(Permission.RATES_READ)
  @ApiOperation({ summary: 'Get paginated rate change audit history' })
  getRateHistory(
    @CurrentTenant() tenant: TenantContext,
    @Param('propertyId', new ParseUUIDPipe()) propertyId: string,
    @Query() query: RateHistoryQueryDto,
  ) {
    return this.ratesService.getRateHistory(tenant, propertyId, query);
  }
}

