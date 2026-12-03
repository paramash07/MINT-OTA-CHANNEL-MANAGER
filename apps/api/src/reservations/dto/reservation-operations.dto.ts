import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ReservationSource, ReservationStatus } from '@mint/shared';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsEmail,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { ReservationRoomInputDto } from './create-reservation.dto';

const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

export enum ReservationSortField {
  BOOKED_AT = 'bookedAt',
  CHECK_IN_DATE = 'checkInDate',
  CHECK_OUT_DATE = 'checkOutDate',
  TOTAL_AMOUNT = 'totalAmount',
  CREATED_AT = 'createdAt',
}

export enum SortOrder {
  ASC = 'asc',
  DESC = 'desc',
}

export class ListReservationsQueryDto {
  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({ default: 20 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 20;

  @ApiPropertyOptional({ description: 'Search by reservationCode or guestName' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

  @ApiPropertyOptional({ enum: ReservationStatus })
  @IsOptional()
  @IsEnum(ReservationStatus)
  status?: ReservationStatus;

  @ApiPropertyOptional({ enum: ReservationSource })
  @IsOptional()
  @IsEnum(ReservationSource)
  source?: ReservationSource;

  @ApiPropertyOptional({ example: '2026-12-01' })
  @IsOptional()
  @Matches(DATE_REGEX, { message: 'checkInFrom must be YYYY-MM-DD' })
  checkInFrom?: string;

  @ApiPropertyOptional({ example: '2026-12-31' })
  @IsOptional()
  @Matches(DATE_REGEX, { message: 'checkInTo must be YYYY-MM-DD' })
  checkInTo?: string;

  @ApiPropertyOptional({ example: '2026-12-01' })
  @IsOptional()
  @Matches(DATE_REGEX, { message: 'checkOutFrom must be YYYY-MM-DD' })
  checkOutFrom?: string;

  @ApiPropertyOptional({ example: '2026-12-31' })
  @IsOptional()
  @Matches(DATE_REGEX, { message: 'checkOutTo must be YYYY-MM-DD' })
  checkOutTo?: string;

  @ApiPropertyOptional({ enum: ReservationSortField, default: ReservationSortField.BOOKED_AT })
  @IsOptional()
  @IsEnum(ReservationSortField)
  sortBy?: ReservationSortField = ReservationSortField.BOOKED_AT;

  @ApiPropertyOptional({ enum: SortOrder, default: SortOrder.DESC })
  @IsOptional()
  @IsEnum(SortOrder)
  sortOrder?: SortOrder = SortOrder.DESC;
}

export class ReservationHistoryQueryDto {
  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({ default: 25 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 25;
}

export class ModifyReservationDto {
  @ApiProperty({ minimum: 1, description: 'Optimistic concurrency version' })
  @IsInt()
  @Min(1)
  expectedVersion!: number;

  @ApiPropertyOptional({ example: '2026-12-20' })
  @IsOptional()
  @Matches(DATE_REGEX, { message: 'checkInDate must be YYYY-MM-DD' })
  checkInDate?: string;

  @ApiPropertyOptional({ example: '2026-12-24' })
  @IsOptional()
  @Matches(DATE_REGEX, { message: 'checkOutDate must be YYYY-MM-DD' })
  checkOutDate?: string;

  @ApiPropertyOptional({ example: 'Aarav Mehta' })
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(150)
  guestName?: string;

  @ApiPropertyOptional({ example: 'aarav.mehta@example.com' })
  @IsOptional()
  @IsEmail()
  @MaxLength(255)
  guestEmail?: string;

  @ApiPropertyOptional({ example: '+919876543210' })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  guestPhone?: string;

  @ApiPropertyOptional({ maxLength: 1000 })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  specialRequests?: string;

  @ApiPropertyOptional({ type: [ReservationRoomInputDto] })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => ReservationRoomInputDto)
  rooms?: ReservationRoomInputDto[];
}

export class CancelReservationDto {
  @ApiProperty({ minimum: 1, description: 'Optimistic concurrency version' })
  @IsInt()
  @Min(1)
  expectedVersion!: number;

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  cancellationReason?: string;
}

