import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { PaginatedResponse, Permission, ReservationDetail, ReservationSummary } from '@mint/shared';
import { Request } from 'express';
import { CurrentTenant } from '../auth/decorators/current-user.decorator';
import { RequirePermissions } from '../auth/decorators/permissions.decorator';
import { TenantContextGuard } from '../auth/guards/tenant-context.guard';
import { TenantContext } from '../auth/types/auth-request.types';
import { CreateReservationDto } from './dto/create-reservation.dto';
import {
  CancelReservationDto,
  ListReservationsQueryDto,
  ModifyReservationDto,
  ReservationHistoryQueryDto,
} from './dto/reservation-operations.dto';
import { ReservationsService } from './reservations.service';

@ApiTags('Reservations')
@ApiBearerAuth()
@UseGuards(TenantContextGuard)
@Controller('properties/:propertyId/reservations')
export class ReservationsController {
  constructor(private readonly reservationsService: ReservationsService) {}

  @Get()
  @RequirePermissions(Permission.RESERVATIONS_READ)
  @ApiOperation({ summary: 'List reservations with pagination, filtering, and sorting' })
  listReservations(
    @CurrentTenant() tenant: TenantContext,
    @Param('propertyId', new ParseUUIDPipe()) propertyId: string,
    @Query() query: ListReservationsQueryDto,
  ): Promise<PaginatedResponse<ReservationSummary>> {
    return this.reservationsService.listReservations(tenant, propertyId, query);
  }

  @Get(':reservationId')
  @RequirePermissions(Permission.RESERVATIONS_READ)
  @ApiOperation({ summary: 'Get reservation detail including room allocations, snapshots, and history' })
  getReservation(
    @CurrentTenant() tenant: TenantContext,
    @Param('propertyId', new ParseUUIDPipe()) propertyId: string,
    @Param('reservationId', new ParseUUIDPipe()) reservationId: string,
  ): Promise<ReservationDetail & { history: unknown[] }> {
    return this.reservationsService.getReservation(tenant, propertyId, reservationId);
  }

  @Get(':reservationId/history')
  @RequirePermissions(Permission.RESERVATIONS_READ)
  @ApiOperation({ summary: 'Get paginated non-PII reservation audit history' })
  getReservationHistory(
    @CurrentTenant() tenant: TenantContext,
    @Param('propertyId', new ParseUUIDPipe()) propertyId: string,
    @Param('reservationId', new ParseUUIDPipe()) reservationId: string,
    @Query() query: ReservationHistoryQueryDto,
  ) {
    return this.reservationsService.getReservationHistory(
      tenant,
      propertyId,
      reservationId,
      query,
    );
  }

  @Post()
  @RequirePermissions(Permission.RESERVATIONS_WRITE)
  @ApiHeader({
    name: 'idempotency-key',
    required: false,
    description: 'Unique key for safe retryable direct reservation creation',
  })
  @ApiOperation({ summary: 'Create a DIRECT reservation with atomic inventory allocation' })
  @ApiResponse({ status: 201, description: 'Reservation confirmed and inventory allocated' })
  @ApiResponse({ status: 409, description: 'Insufficient inventory or idempotency key conflict' })
  createReservation(
    @CurrentTenant() tenant: TenantContext,
    @Param('propertyId', new ParseUUIDPipe()) propertyId: string,
    @Body() dto: CreateReservationDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() req: Request,
  ): Promise<ReservationDetail> {
    return this.reservationsService.createReservation(
      tenant,
      propertyId,
      dto,
      idempotencyKey,
      req.ip,
    );
  }

  @Patch(':reservationId')
  @RequirePermissions(Permission.RESERVATIONS_WRITE)
  @ApiHeader({ name: 'idempotency-key', required: true })
  @ApiOperation({ summary: 'Modify reservation dates, rooms, or guest details with net inventory delta' })
  @ApiResponse({ status: 200, description: 'Reservation modified atomically' })
  @ApiResponse({ status: 409, description: 'Version conflict, insufficient inventory, or idempotency mismatch' })
  modifyReservation(
    @CurrentTenant() tenant: TenantContext,
    @Param('propertyId', new ParseUUIDPipe()) propertyId: string,
    @Param('reservationId', new ParseUUIDPipe()) reservationId: string,
    @Body() dto: ModifyReservationDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() req: Request,
  ): Promise<ReservationDetail> {
    return this.reservationsService.modifyReservation(
      tenant,
      propertyId,
      reservationId,
      dto,
      idempotencyKey,
      req.ip,
    );
  }

  @Post(':reservationId/cancel')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.RESERVATIONS_WRITE)
  @ApiHeader({ name: 'idempotency-key', required: true })
  @ApiOperation({ summary: 'Cancel reservation and atomically restore reserved inventory' })
  @ApiResponse({ status: 200, description: 'Reservation cancelled and inventory restored' })
  @ApiResponse({ status: 409, description: 'Already cancelled, version conflict, or idempotency mismatch' })
  cancelReservation(
    @CurrentTenant() tenant: TenantContext,
    @Param('propertyId', new ParseUUIDPipe()) propertyId: string,
    @Param('reservationId', new ParseUUIDPipe()) reservationId: string,
    @Body() dto: CancelReservationDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() req: Request,
  ): Promise<ReservationDetail> {
    return this.reservationsService.cancelReservation(
      tenant,
      propertyId,
      reservationId,
      dto,
      idempotencyKey,
      req.ip,
    );
  }
}
