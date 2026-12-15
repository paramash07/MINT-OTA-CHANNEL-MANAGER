import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CredentialHandle } from './adapters/core/credential-handle';
import { OtaAdapterError } from './adapters/core/ota-adapter-error';
import { CredentialEncryptionService } from './credential-encryption.service';

/** Identifies one OTA account. All three ids must come from server-side records. */
export interface OtaAccountScope {
  tenantId: string;
  propertyId: string;
  accountId: string;
}

/** The nonce and key version identify the encrypted envelope opened for verification. */
export interface OtaCredentialRevision {
  credentialNonce: string;
  credentialKeyVersion: number;
}
/**
 * The only path from stored, encrypted OTA credentials to an adapter (Phase 8E).
 *
 * - The account is loaded by tenant + property + account id together, so a mismatched
 *   scope behaves exactly like a missing account.
 * - Credentials are released only for a non-suspended tenant, an active property and
 *   an enabled (`CONNECTED`) account whose credentials are stored and not revoked.
 * - Decryption happens per call; nothing is cached, logged or returned to controllers.
 *   The result is a redacting `CredentialHandle` the caller must `dispose()`.
 */
@Injectable()
export class OtaCredentialAccessService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly encryption: CredentialEncryptionService,
  ) {}

  async openCredentials(
    scope: OtaAccountScope, revision?: OtaCredentialRevision, db: Prisma.TransactionClient = this.prisma,
  ): Promise<CredentialHandle> {
    const account = await db.otaChannelAccount.findFirst({
      where: { id: scope.accountId, tenantId: scope.tenantId, propertyId: scope.propertyId, ...revision },
      select: {
        id: true,
        tenantId: true,
        status: true,
        encryptedCredentials: true,
        credentialNonce: true,
        credentialAuthTag: true,
        credentialKeyVersion: true,
        credentialsRevokedAt: true,
        tenant: { select: { status: true } },
        property: { select: { isActive: true } },
      },
    });

    if (!account) {
      throw new OtaAdapterError('NOT_CONFIGURED', 'OTA account not found for this tenant and property', {
        code: 'OTA_ACCOUNT_NOT_FOUND',
      });
    }
    // Suspension is otherwise only enforced at login/refresh; work started outside a
    // request (proposed Phase 8F workers) must re-check it here.
    if (account.tenant.status === 'SUSPENDED') {
      throw new OtaAdapterError('PERMISSION', 'The tenant is suspended', { code: 'OTA_TENANT_SUSPENDED' });
    }
    if (!account.property.isActive) {
      throw new OtaAdapterError('NOT_CONFIGURED', 'The property is inactive', { code: 'OTA_PROPERTY_INACTIVE' });
    }
    if (account.status !== 'CONNECTED') {
      throw new OtaAdapterError('NOT_CONFIGURED', 'OTA account is not enabled', { code: 'OTA_ACCOUNT_NOT_ENABLED' });
    }
    if (
      account.credentialsRevokedAt ||
      !account.encryptedCredentials ||
      !account.credentialNonce ||
      !account.credentialAuthTag ||
      account.credentialKeyVersion === null
    ) {
      throw new OtaAdapterError('NOT_CONFIGURED', 'OTA account has no usable stored credentials', {
        code: 'OTA_CREDENTIALS_NOT_CONFIGURED',
      });
    }

    let values: Record<string, unknown>;
    try {
      values = this.encryption.decryptJson(
        {
          ciphertext: account.encryptedCredentials,
          nonce: account.credentialNonce,
          authTag: account.credentialAuthTag,
          keyVersion: account.credentialKeyVersion,
        },
        account.tenantId,
        account.id,
      );
    } catch {
      // The underlying message is not propagated; it is not needed to act on this.
      throw new OtaAdapterError('NOT_CONFIGURED', 'Stored OTA credentials could not be decrypted', {
        code: 'OTA_CREDENTIALS_UNREADABLE',
      });
    }
    return new CredentialHandle(values);
  }
}
