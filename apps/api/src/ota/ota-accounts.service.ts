import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { OtaProviderCode, Prisma } from '@prisma/client';
import { UserRole } from '@mint/shared';
import { randomUUID } from 'crypto';
import { AuditService } from '../audit/audit.service';
import { TenantContext } from '../auth/types/auth-request.types';
import { PrismaService } from '../prisma/prisma.service';
import { CredentialEncryptionService } from './credential-encryption.service';
import {
  CreateOtaChannelAccountDto,
  UpdateOtaChannelAccountDto,
  UpdateOtaCredentialsDto,
} from './dto/ota-accounts.dto';

@Injectable()
export class OtaAccountsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
    private readonly credentialEncryption: CredentialEncryptionService,
  ) {}

  async listProviders(tenant: TenantContext, propertyId: string) {
    await this.assertPropertyAccess(tenant, propertyId);
    return this.prisma.otaProvider.findMany({
      where: { isActive: true },
      select: {
        id: true,
        code: true,
        name: true,
        description: true,
        capabilities: true,
      },
      orderBy: { name: 'asc' },
    });
  }

  async listAccounts(tenant: TenantContext, propertyId: string) {
    await this.assertPropertyAccess(tenant, propertyId);
    const accounts = await this.prisma.otaChannelAccount.findMany({
      where: { tenantId: tenant.tenantId, propertyId },
      include: {
        provider: { select: { id: true, code: true, name: true } },
        propertyMappings: {
          where: { status: 'ACTIVE' },
          select: {
            externalPropertyId: true,
            externalPropertyName: true,
            status: true,
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });
    return accounts.map((account) => this.toSafeAccount(account));
  }

  async getAccount(
    tenant: TenantContext,
    propertyId: string,
    accountId: string,
  ) {
    const account = await this.assertAccountAccess(
      tenant,
      propertyId,
      accountId,
    );
    return this.toSafeAccount(account);
  }

  async createAccount(
    tenant: TenantContext,
    propertyId: string,
    dto: CreateOtaChannelAccountDto,
    ipAddress?: string,
  ) {
    await this.assertPropertyAccess(tenant, propertyId);

    const provider = await this.prisma.otaProvider.findFirst({
      where: {
        code: dto.providerCode as OtaProviderCode,
        isActive: true,
      },
      select: { id: true, code: true, name: true },
    });
    if (!provider) {
      throw new BadRequestException('OTA provider is unavailable');
    }

    const accountId = randomUUID();
    let envelope:
      | ReturnType<CredentialEncryptionService['encryptJson']>
      | undefined;
    if (dto.credentials !== undefined) {
      envelope = this.credentialEncryption.encryptJson(
        dto.credentials,
        tenant.tenantId,
        accountId,
      );
    }

    let account;
    try {
      account = await this.prisma.$transaction(async (tx) => {
        const created = await tx.otaChannelAccount.create({
          data: {
            id: accountId,
            tenantId: tenant.tenantId,
            propertyId,
            providerId: provider.id,
            status: 'DISCONNECTED',
            ...(envelope
              ? {
                  encryptedCredentials: envelope.ciphertext,
                  credentialNonce: envelope.nonce,
                  credentialAuthTag: envelope.authTag,
                  credentialKeyVersion: envelope.keyVersion,
                  credentialsUpdatedAt: new Date(),
                }
              : {}),
          },
        });

        if (dto.externalPropertyId) {
          await tx.otaPropertyMapping.create({
            data: {
              tenantId: tenant.tenantId,
              accountId: created.id,
              propertyId,
              externalPropertyId: dto.externalPropertyId.trim(),
              externalPropertyName: dto.externalPropertyName?.trim() || null,
              status: 'ACTIVE',
            },
          });
        }

        return created;
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException(
          'An OTA account already exists for this provider and property',
        );
      }
      throw error;
    }

    await this.auditService.record({
      tenantId: tenant.tenantId,
      actorUserId: tenant.userId,
      action: 'OTA_ACCOUNT_CREATED',
      resourceType: 'OtaChannelAccount',
      resourceId: account.id,
      metadata: {
        propertyId,
        providerCode: provider.code,
        status: 'DISCONNECTED',
        credentialsProvided: dto.credentials !== undefined,
      },
      ipAddress,
    });

    const full = await this.prisma.otaChannelAccount.findUniqueOrThrow({
      where: { id: account.id },
      include: {
        provider: { select: { id: true, code: true, name: true } },
        propertyMappings: {
          select: {
            externalPropertyId: true,
            externalPropertyName: true,
            status: true,
          },
        },
      },
    });
    return this.toSafeAccount(full);
  }

  async updateAccount(
    tenant: TenantContext,
    propertyId: string,
    accountId: string,
    dto: UpdateOtaChannelAccountDto,
    ipAddress?: string,
  ) {
    await this.assertAccountAccess(tenant, propertyId, accountId);

    if (dto.externalPropertyId !== undefined) {
      const externalPropertyId = dto.externalPropertyId.trim();
      if (!externalPropertyId) {
        throw new BadRequestException('externalPropertyId cannot be empty');
      }
      await this.prisma.otaPropertyMapping.upsert({
        where: {
          tenantId_accountId_propertyId: {
            tenantId: tenant.tenantId,
            accountId,
            propertyId,
          },
        },
        create: {
          tenantId: tenant.tenantId,
          accountId,
          propertyId,
          externalPropertyId,
          externalPropertyName: dto.externalPropertyName?.trim() || null,
          status: 'ACTIVE',
        },
        update: {
          externalPropertyId,
          ...(dto.externalPropertyName !== undefined
            ? { externalPropertyName: dto.externalPropertyName.trim() || null }
            : {}),
          status: 'ACTIVE',
        },
      });
    } else if (dto.externalPropertyName !== undefined) {
      await this.prisma.otaPropertyMapping.updateMany({
        where: {
          tenantId: tenant.tenantId,
          accountId,
          propertyId,
        },
        data: {
          externalPropertyName: dto.externalPropertyName.trim() || null,
        },
      });
    }

    await this.prisma.otaChannelAccount.update({
      where: { id: accountId },
      data: { updatedAt: new Date() },
    });

    await this.auditService.record({
      tenantId: tenant.tenantId,
      actorUserId: tenant.userId,
      action: 'OTA_ACCOUNT_UPDATED',
      resourceType: 'OtaChannelAccount',
      resourceId: accountId,
      metadata: { propertyId, settingsChanged: true },
      ipAddress,
    });
    return this.getAccount(tenant, propertyId, accountId);
  }

  async updateCredentials(
    tenant: TenantContext,
    propertyId: string,
    accountId: string,
    dto: UpdateOtaCredentialsDto,
    ipAddress?: string,
  ) {
    await this.assertAccountAccess(tenant, propertyId, accountId);
    const envelope = this.credentialEncryption.encryptJson(
      dto.credentials,
      tenant.tenantId,
      accountId,
    );
    await this.prisma.otaChannelAccount.update({
      where: { id: accountId },
      data: {
        encryptedCredentials: envelope.ciphertext,
        credentialNonce: envelope.nonce,
        credentialAuthTag: envelope.authTag,
        credentialKeyVersion: envelope.keyVersion,
        credentialsUpdatedAt: new Date(),
        credentialsRevokedAt: null,
      },
    });

    await this.auditService.record({
      tenantId: tenant.tenantId,
      actorUserId: tenant.userId,
      action: 'OTA_CREDENTIALS_UPDATED',
      resourceType: 'OtaChannelAccount',
      resourceId: accountId,
      metadata: {
        propertyId,
        keyVersion: envelope.keyVersion,
        credentialsChanged: true,
      },
      ipAddress,
    });
    return this.getAccount(tenant, propertyId, accountId);
  }

  async rotateCredentials(
    tenant: TenantContext,
    propertyId: string,
    accountId: string,
    ipAddress?: string,
  ) {
    const account = await this.assertAccountAccess(
      tenant,
      propertyId,
      accountId,
    );
    if (
      !account.encryptedCredentials ||
      !account.credentialNonce ||
      !account.credentialAuthTag ||
      !account.credentialKeyVersion
    ) {
      throw new BadRequestException('No credentials are stored for this account');
    }

    const plaintext = this.credentialEncryption.decryptJson(
      {
        ciphertext: account.encryptedCredentials,
        nonce: account.credentialNonce,
        authTag: account.credentialAuthTag,
        keyVersion: account.credentialKeyVersion,
      },
      tenant.tenantId,
      accountId,
    );
    const envelope = this.credentialEncryption.encryptJson(
      plaintext,
      tenant.tenantId,
      accountId,
    );
    await this.prisma.otaChannelAccount.update({
      where: { id: accountId },
      data: {
        encryptedCredentials: envelope.ciphertext,
        credentialNonce: envelope.nonce,
        credentialAuthTag: envelope.authTag,
        credentialKeyVersion: envelope.keyVersion,
        credentialsUpdatedAt: new Date(),
        credentialsRevokedAt: null,
      },
    });

    await this.auditService.record({
      tenantId: tenant.tenantId,
      actorUserId: tenant.userId,
      action: 'OTA_CREDENTIALS_ROTATED',
      resourceType: 'OtaChannelAccount',
      resourceId: accountId,
      metadata: {
        propertyId,
        previousKeyVersion: account.credentialKeyVersion,
        currentKeyVersion: envelope.keyVersion,
      },
      ipAddress,
    });
    return this.getAccount(tenant, propertyId, accountId);
  }

  async setActive(
    tenant: TenantContext,
    propertyId: string,
    accountId: string,
    active: boolean,
    ipAddress?: string,
  ) {
    const account = await this.assertAccountAccess(
      tenant,
      propertyId,
      accountId,
    );
    if (active) {
      if (
        !account.encryptedCredentials ||
        !account.credentialNonce ||
        !account.credentialAuthTag ||
        !account.credentialKeyVersion ||
        account.credentialsRevokedAt
      ) {
        throw new BadRequestException(
          'Credentials are required before activating an OTA account',
        );
      }
    }

    const updated = await this.prisma.otaChannelAccount.update({
      where: { id: accountId },
      data: {
        status: active ? 'CONNECTED' : 'DISABLED',
        lastErrorCode: null,
      },
      include: {
        provider: { select: { id: true, code: true, name: true } },
        propertyMappings: {
          select: {
            externalPropertyId: true,
            externalPropertyName: true,
            status: true,
          },
        },
      },
    });

    await this.auditService.record({
      tenantId: tenant.tenantId,
      actorUserId: tenant.userId,
      action: active
        ? 'OTA_ACCOUNT_ACTIVATED'
        : 'OTA_ACCOUNT_DEACTIVATED',
      resourceType: 'OtaChannelAccount',
      resourceId: accountId,
      metadata: { propertyId, status: updated.status },
      ipAddress,
    });
    return this.toSafeAccount(updated);
  }

  async disconnect(
    tenant: TenantContext,
    propertyId: string,
    accountId: string,
    ipAddress?: string,
  ) {
    await this.assertAccountAccess(tenant, propertyId, accountId);
    const revokedAt = new Date();
    const updated = await this.prisma.otaChannelAccount.update({
      where: { id: accountId },
      data: {
        status: 'DISCONNECTED',
        encryptedCredentials: null,
        credentialNonce: null,
        credentialAuthTag: null,
        credentialKeyVersion: null,
        credentialsRevokedAt: revokedAt,
        lastErrorCode: null,
      },
      include: {
        provider: { select: { id: true, code: true, name: true } },
        propertyMappings: {
          select: {
            externalPropertyId: true,
            externalPropertyName: true,
            status: true,
          },
        },
      },
    });

    await this.auditService.record({
      tenantId: tenant.tenantId,
      actorUserId: tenant.userId,
      action: 'OTA_ACCOUNT_DISCONNECTED',
      resourceType: 'OtaChannelAccount',
      resourceId: accountId,
      metadata: { propertyId, credentialsRevoked: true, status: 'DISCONNECTED' },
      ipAddress,
    });
    return this.toSafeAccount(updated);
  }

  private async assertPropertyAccess(
    tenant: TenantContext,
    propertyId: string,
  ) {
    const property = await this.prisma.property.findFirst({
      where: { id: propertyId, tenantId: tenant.tenantId },
      select: { id: true },
    });
    if (!property) {
      throw new NotFoundException('Property not found');
    }
    const isTenantWideAdmin =
      tenant.role === UserRole.TENANT_OWNER ||
      tenant.role === UserRole.HOTEL_ADMIN;
    if (!isTenantWideAdmin && !tenant.propertyIds.includes(propertyId)) {
      throw new ForbiddenException('You do not have access to this property');
    }
  }

  private async assertAccountAccess(
    tenant: TenantContext,
    propertyId: string,
    accountId: string,
  ) {
    await this.assertPropertyAccess(tenant, propertyId);
    const account = await this.prisma.otaChannelAccount.findFirst({
      where: {
        id: accountId,
        tenantId: tenant.tenantId,
        propertyId,
      },
      include: {
        provider: { select: { id: true, code: true, name: true } },
        propertyMappings: {
          select: {
            externalPropertyId: true,
            externalPropertyName: true,
            status: true,
          },
        },
      },
    });
    if (!account) {
      throw new NotFoundException('OTA channel account not found');
    }
    return account;
  }

  private toSafeAccount(account: {
    id: string;
    tenantId: string;
    propertyId: string;
    providerId: string;
    status: string;
    credentialKeyVersion: number | null;
    credentialsUpdatedAt: Date | null;
    credentialsRevokedAt: Date | null;
    lastHealthCheckAt: Date | null;
    lastSuccessfulSyncAt: Date | null;
    lastErrorCode: string | null;
    createdAt: Date;
    updatedAt: Date;
    provider: { id: string; code: string; name: string };
    propertyMappings: Array<{
      externalPropertyId: string;
      externalPropertyName: string | null;
      status: string;
    }>;
  }) {
    return {
      id: account.id,
      tenantId: account.tenantId,
      propertyId: account.propertyId,
      provider: account.provider,
      status: account.status,
      credentialsConfigured: account.credentialKeyVersion !== null,
      credentialsUpdatedAt: account.credentialsUpdatedAt,
      credentialsRevokedAt: account.credentialsRevokedAt,
      lastHealthCheckAt: account.lastHealthCheckAt,
      lastSuccessfulSyncAt: account.lastSuccessfulSyncAt,
      lastErrorCode: account.lastErrorCode,
      propertyMappings: account.propertyMappings,
      createdAt: account.createdAt,
      updatedAt: account.updatedAt,
    };
  }
}
