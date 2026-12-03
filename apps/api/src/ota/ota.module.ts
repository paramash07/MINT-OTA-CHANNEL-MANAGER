import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { CredentialEncryptionService } from './credential-encryption.service';
import { OtaAccountsController } from './ota-accounts.controller';
import { OtaAccountsService } from './ota-accounts.service';

@Module({
  imports: [AuthModule],
  controllers: [OtaAccountsController],
  providers: [CredentialEncryptionService, OtaAccountsService],
  exports: [CredentialEncryptionService, OtaAccountsService],
})
export class OtaModule {}
