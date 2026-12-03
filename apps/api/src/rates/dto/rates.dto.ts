import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { MealPlan } from '@mint/shared';
import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

export class ListRatePlansQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID('4')
  roomTypeId?: string;

  @ApiPropertyOptional({ enum: MealPlan })
  @IsOptional()
  @IsEnum(MealPlan)
  mealPlan?: MealPlan;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class CreateRatePlanDto {
  @ApiProperty({ example: 'BAR' })
  @IsString()
  @MinLength(2)
  @MaxLength(32)
  code!: string;

  @ApiProperty({ example: 'Best Available Rate (Room Only)' })
  @IsString()
  @MinLength(2)
  @MaxLength(150)
  name!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  @ApiProperty({ enum: MealPlan, default: MealPlan.ROOM_ONLY })
  @IsEnum(MealPlan)
  mealPlan!: MealPlan;

  @ApiPropertyOptional({ description: 'Optional room type scope; null applies to all room types' })
  @IsOptional()
  @IsUUID('4')
  roomTypeId?: string;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  isRefundable?: boolean;
}

export class UpdateRatePlanDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(150)
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  @ApiPropertyOptional({ enum: MealPlan })
  @IsOptional()
  @IsEnum(MealPlan)
  mealPlan?: MealPlan;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isRefundable?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class RateCalendarQueryDto {
  @ApiProperty()
  @IsUUID('4')
  roomTypeId!: string;

  @ApiProperty()
  @IsUUID('4')
  ratePlanId!: string;

  @ApiProperty({ example: '2026-12-03' })
  @Matches(DATE_REGEX, { message: 'from must be YYYY-MM-DD' })
  from!: string;

  @ApiProperty({ example: '2026-12-16' })
  @Matches(DATE_REGEX, { message: 'to must be YYYY-MM-DD' })
  to!: string;
}

export class UpsertDailyRateDto {
  @ApiProperty()
  @IsUUID('4')
  roomTypeId!: string;

  @ApiProperty()
  @IsUUID('4')
  ratePlanId!: string;

  @ApiProperty({ example: '2026-12-03' })
  @Matches(DATE_REGEX, { message: 'rateDate must be YYYY-MM-DD' })
  rateDate!: string;

  @ApiProperty({ example: 5500 })
  @IsNumber()
  @IsPositive()
  baseRate!: number;

  @ApiPropertyOptional({ example: 'INR' })
  @IsOptional()
  @IsString()
  @Length(3, 3)
  currency?: string;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsNumber()
  @IsPositive()
  minRate?: number | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsNumber()
  @IsPositive()
  maxRate?: number | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @ApiPropertyOptional({ description: 'Optimistic concurrency version check' })
  @IsOptional()
  @IsInt()
  @Min(1)
  expectedVersion?: number;

  @ApiPropertyOptional({ maxLength: 255 })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  reason?: string;
}

export class BulkRateUpdateDto {
  @ApiProperty()
  @IsUUID('4')
  roomTypeId!: string;

  @ApiProperty()
  @IsUUID('4')
  ratePlanId!: string;

  @ApiProperty({ example: '2026-12-03' })
  @Matches(DATE_REGEX, { message: 'fromDate must be YYYY-MM-DD' })
  fromDate!: string;

  @ApiProperty({ example: '2026-12-10' })
  @Matches(DATE_REGEX, { message: 'toDate must be YYYY-MM-DD' })
  toDate!: string;

  @ApiProperty({ example: 6200 })
  @IsNumber()
  @IsPositive()
  baseRate!: number;

  @ApiPropertyOptional({ example: 'INR' })
  @IsOptional()
  @IsString()
  @Length(3, 3)
  currency?: string;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsNumber()
  @IsPositive()
  minRate?: number | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsNumber()
  @IsPositive()
  maxRate?: number | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @ApiPropertyOptional({ maxLength: 255 })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  reason?: string;
}

export class RateHistoryQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID('4')
  roomTypeId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID('4')
  ratePlanId?: string;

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

