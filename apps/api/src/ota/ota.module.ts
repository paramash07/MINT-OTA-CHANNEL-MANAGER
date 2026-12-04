import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { CredentialEncryptionService } from './credential-encryption.service';
import { OtaAccountsController } from './ota-accounts.controller';
import { OtaAccountsService } from './ota-accounts.service';
import { OtaPropertyMappingsController } from './ota-property-mappings.controller';
import { OtaPropertyMappingsService } from './ota-property-mappings.service';
import { OtaRatePlanMappingsController } from './ota-rate-plan-mappings.controller';
import { OtaRatePlanMappingsService } from './ota-rate-plan-mappings.service';
import { OtaRoomMappingsController } from './ota-room-mappings.controller';
import { OtaRoomMappingsService } from './ota-room-mappings.service';

@Module({
  imports: [AuthModule],
  controllers: [
    OtaAccountsController,
    OtaPropertyMappingsController,
    OtaRoomMappingsController,
    OtaRatePlanMappingsController,
  ],
  providers: [
    CredentialEncryptionService,
    OtaAccountsService,
    OtaPropertyMappingsService,
    OtaRoomMappingsService,
    OtaRatePlanMappingsService,
  ],
  exports: [
    CredentialEncryptionService,
    OtaAccountsService,
    OtaPropertyMappingsService,
    OtaRoomMappingsService,
    OtaRatePlanMappingsService,
  ],
})
export class OtaModule {}
