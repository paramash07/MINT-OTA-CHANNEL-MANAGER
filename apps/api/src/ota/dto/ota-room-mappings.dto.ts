import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, IsUUID, Matches, MaxLength } from 'class-validator';
import {
  EXTERNAL_ID_REGEX,
  EXTERNAL_NAME_REGEX,
  externalNameMessage,
  OTA_MAPPING_STATUSES,
  OtaMappingStatusValue,
} from './ota-property-mappings.dto';

export class UpsertOtaRoomMappingDto {
  @ApiProperty({ maxLength: 150, example: '123456701' })
  @IsString()
  @MaxLength(150)
  @Matches(EXTERNAL_ID_REGEX, {
    message: 'externalRoomId must be non-empty and contain no control characters',
  })
  externalRoomId!: string;

  @ApiPropertyOptional({ maxLength: 255 })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  @Matches(EXTERNAL_NAME_REGEX, { message: externalNameMessage('externalRoomName') })
  externalRoomName?: string;
}

export class OtaAccountRoomMappingQueryDto {
  @ApiPropertyOptional({ enum: OTA_MAPPING_STATUSES })
  @IsOptional()
  @IsIn(OTA_MAPPING_STATUSES)
  status?: OtaMappingStatusValue;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID('4')
  roomTypeId?: string;
}

export class OtaRoomMappingQueryDto extends OtaAccountRoomMappingQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID('4')
  accountId?: string;
}
