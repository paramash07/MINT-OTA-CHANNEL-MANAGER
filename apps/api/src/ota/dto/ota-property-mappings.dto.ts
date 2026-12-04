import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, Matches, MaxLength } from 'class-validator';

export const OTA_MAPPING_STATUSES = ['ACTIVE', 'INACTIVE', 'INVALID'] as const;
export type OtaMappingStatusValue = (typeof OTA_MAPPING_STATUSES)[number];

// At least one visible character and no control characters.
export const EXTERNAL_ID_REGEX = /^(?=.*\S)\P{Cc}+$/u;
export const EXTERNAL_ID_MESSAGE =
  'externalPropertyId must be non-empty and contain no control characters';

// Display names may be empty (clears the name) but never contain control characters;
// PostgreSQL text columns reject NUL, which would otherwise surface as a 500.
export const EXTERNAL_NAME_REGEX = /^\P{Cc}*$/u;
export const externalNameMessage = (field: string) =>
  `${field} must not contain control characters`;

export class UpsertOtaPropertyMappingDto {
  @ApiProperty({ maxLength: 150, example: '1234567' })
  @IsString()
  @MaxLength(150)
  @Matches(EXTERNAL_ID_REGEX, { message: EXTERNAL_ID_MESSAGE })
  externalPropertyId!: string;

  @ApiPropertyOptional({ maxLength: 255 })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  @Matches(EXTERNAL_NAME_REGEX, { message: externalNameMessage('externalPropertyName') })
  externalPropertyName?: string;
}

export class OtaPropertyMappingQueryDto {
  @ApiPropertyOptional({ enum: OTA_MAPPING_STATUSES })
  @IsOptional()
  @IsIn(OTA_MAPPING_STATUSES)
  status?: OtaMappingStatusValue;
}
