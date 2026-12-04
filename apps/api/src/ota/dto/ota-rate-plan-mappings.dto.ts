import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, IsUUID, Matches, MaxLength } from 'class-validator';
import {
  EXTERNAL_ID_REGEX,
  EXTERNAL_NAME_REGEX,
  externalNameMessage,
  OTA_MAPPING_STATUSES,
  OtaMappingStatusValue,
} from './ota-property-mappings.dto';

export class UpsertOtaRatePlanMappingDto {
  @ApiProperty({ maxLength: 150, example: '987654' })
  @IsString()
  @MaxLength(150)
  @Matches(EXTERNAL_ID_REGEX, {
    message: 'externalRatePlanId must be non-empty and contain no control characters',
  })
  externalRatePlanId!: string;

  @ApiPropertyOptional({ maxLength: 255 })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  @Matches(EXTERNAL_NAME_REGEX, { message: externalNameMessage('externalRatePlanName') })
  externalRatePlanName?: string;
}

export class OtaAccountRatePlanMappingQueryDto {
  @ApiPropertyOptional({ enum: OTA_MAPPING_STATUSES })
  @IsOptional()
  @IsIn(OTA_MAPPING_STATUSES)
  status?: OtaMappingStatusValue;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID('4')
  roomTypeId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID('4')
  ratePlanId?: string;
}

export class OtaRatePlanMappingQueryDto extends OtaAccountRatePlanMappingQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID('4')
  accountId?: string;
}
