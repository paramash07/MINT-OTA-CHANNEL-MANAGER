import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsOptional,
  IsUUID,
  Matches,
  Max,
  Min,
} from 'class-validator';

const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

export enum BlockAction {
  BLOCK = 'BLOCK',
  RELEASE = 'RELEASE',
}

export class InventoryCalendarQueryDto {
  @ApiProperty()
  @IsUUID('4')
  roomTypeId!: string;

  @ApiProperty({ example: '2026-12-03' })
  @Matches(DATE_REGEX, { message: 'from must be YYYY-MM-DD' })
  from!: string;

  @ApiProperty({ example: '2026-12-16' })
  @Matches(DATE_REGEX, { message: 'to must be YYYY-MM-DD' })
  to!: string;
}

export class UpsertDailyInventoryDto {
  @ApiProperty()
  @IsUUID('4')
  roomTypeId!: string;

  @ApiProperty({ example: '2026-12-03' })
  @Matches(DATE_REGEX, { message: 'inventoryDate must be YYYY-MM-DD' })
  inventoryDate!: string;

  @ApiProperty({ minimum: 0, maximum: 5000 })
  @IsInt()
  @Min(0)
  @Max(5000)
  totalRooms!: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  stopSell?: boolean;

  @ApiPropertyOptional({ minimum: 1, maximum: 365 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(365)
  minimumStay?: number;

  @ApiPropertyOptional({ minimum: 1, maximum: 365, nullable: true })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(365)
  maximumStay?: number | null;
}

export class BulkInventoryUpdateDto {
  @ApiProperty()
  @IsUUID('4')
  roomTypeId!: string;

  @ApiProperty({ example: '2026-12-03' })
  @Matches(DATE_REGEX, { message: 'fromDate must be YYYY-MM-DD' })
  fromDate!: string;

  @ApiProperty({ example: '2026-12-10' })
  @Matches(DATE_REGEX, { message: 'toDate must be YYYY-MM-DD' })
  toDate!: string;

  @ApiPropertyOptional({ minimum: 0, maximum: 5000 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(5000)
  totalRooms?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  stopSell?: boolean;

  @ApiPropertyOptional({ minimum: 1, maximum: 365 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(365)
  minimumStay?: number;

  @ApiPropertyOptional({ minimum: 1, maximum: 365, nullable: true })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(365)
  maximumStay?: number | null;
}

export class AdjustInventoryDto {
  @ApiProperty()
  @IsUUID('4')
  roomTypeId!: string;

  @ApiProperty({ example: '2026-12-03' })
  @Matches(DATE_REGEX, { message: 'fromDate must be YYYY-MM-DD' })
  fromDate!: string;

  @ApiProperty({ example: '2026-12-05' })
  @Matches(DATE_REGEX, { message: 'toDate must be YYYY-MM-DD' })
  toDate!: string;

  @ApiProperty({ description: 'Relative room count change (positive or negative)' })
  @IsInt()
  @Min(-5000)
  @Max(5000)
  delta!: number;
}

export class BlockRoomsDto {
  @ApiProperty()
  @IsUUID('4')
  roomTypeId!: string;

  @ApiProperty({ example: '2026-12-03' })
  @Matches(DATE_REGEX, { message: 'fromDate must be YYYY-MM-DD' })
  fromDate!: string;

  @ApiProperty({ example: '2026-12-05' })
  @Matches(DATE_REGEX, { message: 'toDate must be YYYY-MM-DD' })
  toDate!: string;

  @ApiProperty({ enum: BlockAction })
  @IsEnum(BlockAction)
  action!: BlockAction;

  @ApiProperty({ minimum: 1, maximum: 5000 })
  @IsInt()
  @Min(1)
  @Max(5000)
  rooms!: number;
}

export class StopSellUpdateDto {
  @ApiProperty()
  @IsUUID('4')
  roomTypeId!: string;

  @ApiProperty({ example: '2026-12-03' })
  @Matches(DATE_REGEX, { message: 'fromDate must be YYYY-MM-DD' })
  fromDate!: string;

  @ApiProperty({ example: '2026-12-05' })
  @Matches(DATE_REGEX, { message: 'toDate must be YYYY-MM-DD' })
  toDate!: string;

  @ApiProperty()
  @IsBoolean()
  stopSell!: boolean;
}

export class InventoryHistoryQueryDto {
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

