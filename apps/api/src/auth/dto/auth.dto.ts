import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { PropertyType } from '@mint/shared';
import {
  IsEmail,
  IsEnum,
  IsOptional,
  IsString,
  Length,
  MaxLength,
  MinLength,
} from 'class-validator';

export class RegisterHotelDto {
  @ApiProperty({ example: 'MINT Grand Hospitality Pvt Ltd' })
  @IsString()
  @MinLength(2)
  @MaxLength(150)
  tenantName!: string;

  @ApiProperty({ example: 'Aarav Mehta' })
  @IsString()
  @MinLength(2)
  @MaxLength(150)
  fullName!: string;

  @ApiProperty({ example: 'owner@mintgrand.example' })
  @IsEmail()
  @MaxLength(255)
  email!: string;

  @ApiProperty({ minLength: 10, example: 'StrongHotelPass#2026' })
  @IsString()
  @MinLength(10)
  @MaxLength(128)
  password!: string;

  @ApiProperty({ example: 'MINT Grand Goa' })
  @IsString()
  @MinLength(2)
  @MaxLength(150)
  propertyName!: string;

  @ApiProperty({ enum: PropertyType, example: PropertyType.RESORT })
  @IsEnum(PropertyType)
  propertyType!: PropertyType;

  @ApiProperty({ example: 'Asia/Kolkata' })
  @IsString()
  @MinLength(3)
  @MaxLength(64)
  timezone!: string;

  @ApiProperty({ example: 'INR' })
  @IsString()
  @Length(3, 3)
  currency!: string;

  @ApiProperty({ example: 'IN' })
  @IsString()
  @Length(2, 2)
  countryCode!: string;

  @ApiProperty({ example: 'Goa' })
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  city!: string;

  @ApiPropertyOptional({ example: '123 Beach Road, Calangute' })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  address?: string;

  @ApiPropertyOptional({ example: '+91-9876543210' })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  contactPhone?: string;
}

export class LoginDto {
  @ApiProperty({ example: 'owner@mintgrand.example' })
  @IsEmail()
  email!: string;

  @ApiProperty({ example: 'StrongHotelPass#2026' })
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  password!: string;
}

export class RefreshTokenDto {
  @ApiPropertyOptional({ description: 'Optional fallback if HTTP-only cookie is not used' })
  @IsOptional()
  @IsString()
  refreshToken?: string;
}

