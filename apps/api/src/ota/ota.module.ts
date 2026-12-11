import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { OtaAdapterRegistry } from './adapters/ota-adapter-registry';
import { createProductionAdapters } from './adapters/providers';
import { CredentialEncryptionService } from './credential-encryption.service';
import { OtaAccountsController } from './ota-accounts.controller';
import { OtaAccountsService } from './ota-accounts.service';
import { OtaCredentialAccessService } from './ota-credential-access.service';
import { OtaMappingResolverService } from './ota-mapping-resolver.service';
import { OtaPropertyMappingsController } from './ota-property-mappings.controller';
import { OtaPropertyMappingsService } from './ota-property-mappings.service';
import { OtaRatePlanMappingsController } from './ota-rate-plan-mappings.controller';
import { OtaRatePlanMappingsService } from './ota-rate-plan-mappings.service';
import { OtaRoomMappingsController } from './ota-room-mappings.controller';
import { OtaRoomMappingsService } from './ota-room-mappings.service';
import { OtaSyncRecorderService } from './ota-sync-recorder.service';
import { OtaWebhookPayloadEncryptionService } from './ota-webhook-payload-encryption.service';
import { OtaWebhookService } from './ota-webhook.service';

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
    // Phase 8E adapter framework. Production registers only the provider placeholders;
    // test doubles are refused by the registry (see OtaAdapterRegistry.validate).
    { provide: OtaAdapterRegistry, useFactory: () => new OtaAdapterRegistry(createProductionAdapters()) },
    OtaCredentialAccessService,
    OtaMappingResolverService,
    OtaSyncRecorderService,
    OtaWebhookPayloadEncryptionService,
    OtaWebhookService,
  ],
  exports: [
    CredentialEncryptionService,
    OtaAccountsService,
    OtaPropertyMappingsService,
    OtaRoomMappingsService,
    OtaRatePlanMappingsService,
    OtaAdapterRegistry,
    OtaCredentialAccessService,
    OtaMappingResolverService,
    OtaSyncRecorderService,
  ],
})
export class OtaModule {}
