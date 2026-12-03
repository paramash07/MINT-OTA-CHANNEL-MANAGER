import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { OtaChannel } from '@mint/shared';
import {
  IsBoolean,
  IsEnum,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

export class CreateOtaChannelAccountDto {
  @ApiProperty({ enum: OtaChannel })
  @IsEnum(OtaChannel)
  providerCode!: OtaChannel;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(150)
  externalPropertyId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(255)
  externalPropertyName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsObject()
  credentials?: Record<string, unknown>;
}

export class UpdateOtaChannelAccountDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(150)
  externalPropertyId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(255)
  externalPropertyName?: string;
}

export class UpdateOtaCredentialsDto {
  @ApiProperty()
  @IsObject()
  credentials!: Record<string, unknown>;
}

export class SetOtaAccountActiveDto {
  @ApiProperty()
  @IsBoolean()
  active!: boolean;
}
