import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { OtaChannel } from '@mint/shared';
import {
  IsBoolean,
  IsEnum,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';
import {
  EXTERNAL_ID_MESSAGE,
  EXTERNAL_ID_REGEX,
  EXTERNAL_NAME_REGEX,
  externalNameMessage,
} from './ota-property-mappings.dto';

export class CreateOtaChannelAccountDto {
  @ApiProperty({ enum: OtaChannel })
  @IsEnum(OtaChannel)
  providerCode!: OtaChannel;

  @ApiPropertyOptional({ description: 'Requires ota_mappings:write' })
  @IsOptional()
  @IsString()
  @MaxLength(150)
  @Matches(EXTERNAL_ID_REGEX, { message: EXTERNAL_ID_MESSAGE })
  externalPropertyId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(255)
  @Matches(EXTERNAL_NAME_REGEX, { message: externalNameMessage('externalPropertyName') })
  externalPropertyName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsObject()
  credentials?: Record<string, unknown>;
}

export class UpdateOtaChannelAccountDto {
  @ApiPropertyOptional({ description: 'Requires ota_mappings:write' })
  @IsOptional()
  @IsString()
  @MaxLength(150)
  @Matches(EXTERNAL_ID_REGEX, { message: EXTERNAL_ID_MESSAGE })
  externalPropertyId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(255)
  @Matches(EXTERNAL_NAME_REGEX, { message: externalNameMessage('externalPropertyName') })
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
