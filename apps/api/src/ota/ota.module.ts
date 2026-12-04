import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { CredentialEncryptionService } from './credential-encryption.service';
import { OtaAccountsController } from './ota-accounts.controller';
import { OtaAccountsService } from './ota-accounts.service';
import { OtaPropertyMappingsController } from './ota-property-mappings.controller';
import { OtaPropertyMappingsService } from './ota-property-mappings.service';

@Module({
  imports: [AuthModule],
  controllers: [OtaAccountsController, OtaPropertyMappingsController],
  providers: [
    CredentialEncryptionService,
    OtaAccountsService,
    OtaPropertyMappingsService,
  ],
  exports: [
    CredentialEncryptionService,
    OtaAccountsService,
    OtaPropertyMappingsService,
  ],
})
export class OtaModule {}
