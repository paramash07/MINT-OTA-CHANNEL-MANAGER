import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsEmail,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';

const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

export class ReservationRoomInputDto {
  @ApiProperty()
  @IsUUID('4')
  roomTypeId!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID('4')
  ratePlanId?: string;

  @ApiProperty({ minimum: 1, maximum: 100 })
  @IsInt()
  @Min(1)
  @Max(100)
  quantity!: number;

  @ApiProperty({ minimum: 1, maximum: 20 })
  @IsInt()
  @Min(1)
  @Max(20)
  adults!: number;

  @ApiProperty({ minimum: 0, maximum: 20 })
  @IsInt()
  @Min(0)
  @Max(20)
  children!: number;
}

export class CreateReservationDto {
  @ApiProperty({ example: '2026-12-20' })
  @Matches(DATE_REGEX, { message: 'checkInDate must be YYYY-MM-DD' })
  checkInDate!: string;

  @ApiProperty({ example: '2026-12-23' })
  @Matches(DATE_REGEX, { message: 'checkOutDate must be YYYY-MM-DD' })
  checkOutDate!: string;

  @ApiProperty({ example: 'Aarav Mehta' })
  @IsString()
  @MinLength(2)
  @MaxLength(150)
  guestName!: string;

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

  @ApiProperty({ type: [ReservationRoomInputDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => ReservationRoomInputDto)
  rooms!: ReservationRoomInputDto[];
}

