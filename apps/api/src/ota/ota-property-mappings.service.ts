import { lockOtaMappingScope, runOtaMappingTransaction } from './ota-mapping-transaction';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { hasAllPermissions, Permission, UserRole } from '@mint/shared';
import { AuditService } from '../audit/audit.service';
import { TenantContext } from '../auth/types/auth-request.types';
import { PrismaService } from '../prisma/prisma.service';
import {
  OtaPropertyMappingQueryDto,
  UpsertOtaPropertyMappingDto,
} from './dto/ota-property-mappings.dto';

const MAPPING_INCLUDE = {
  account: {
    select: {
      id: true,
      status: true,
      provider: { select: { id: true, code: true, name: true } },
    },
  },
} satisfies Prisma.OtaPropertyMappingInclude;

export type MappingWithAccount = Prisma.OtaPropertyMappingGetPayload<{
  include: typeof MAPPING_INCLUDE;
}>;

export interface PropertyMappingChanges {
  externalPropertyId?: string;
  externalPropertyName?: string | null;
}

export interface PropertyMappingWriteResult {
  mapping: MappingWithAccount;
  previous: { externalPropertyId: string; externalPropertyName: string | null } | null;
  changed: boolean;
}

const DUPLICATE_EXTERNAL_ID_MESSAGE =
  'This external property ID is already actively mapped to another property for this OTA provider';

@Injectable()
export class OtaPropertyMappingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  async listMappings(
    tenant: TenantContext,
    propertyId: string,
    query: OtaPropertyMappingQueryDto,
  ) {
    await this.assertPropertyAccess(tenant, propertyId);
    const mappings = await this.prisma.otaPropertyMapping.findMany({
      where: {
        tenantId: tenant.tenantId,
        propertyId,
        ...(query.status ? { status: query.status } : {}),
      },
      include: MAPPING_INCLUDE,
      orderBy: { createdAt: 'asc' },
    });
    return mappings.map((mapping) => this.toSafeMapping(mapping));
  }

  async getMapping(
    tenant: TenantContext,
    propertyId: string,
    accountId: string,
  ) {
    await this.assertAccountAccess(tenant, propertyId, accountId);
    const mapping = await this.findMapping(tenant, propertyId, accountId);
    if (!mapping) {
      throw new NotFoundException('OTA property mapping not found');
    }
    return this.toSafeMapping(mapping);
  }

  /**
   * Creates the account's property mapping (as ACTIVE) or replaces its external
   * identity. An existing mapping keeps its status; use activate/deactivate to change it.
   */
  async upsertMapping(
    tenant: TenantContext,
    propertyId: string,
    accountId: string,
    dto: UpsertOtaPropertyMappingDto,
    ipAddress?: string,
  ) {
    const account = await this.assertAccountAccess(tenant, propertyId, accountId);
    this.assertCanWriteMappings(tenant);

    let result: PropertyMappingWriteResult;
    try {
      result = await runOtaMappingTransaction(this.prisma, async (tx) => {
        await lockOtaMappingScope(tx, { tenantId: tenant.tenantId, propertyId, accountId });
        return this.upsertInTx(tx, tenant, propertyId, account, {
          externalPropertyId: dto.externalPropertyId,
          externalPropertyName: dto.externalPropertyName ?? null,
        });
      });
    } catch (error) {
      this.rethrowUniqueViolation(error);
      throw error;
    }

    await this.recordUpsertAudit(tenant, propertyId, account, result, ipAddress);
    return this.toSafeMapping(result.mapping);
  }

  /**
   * The single write path for property mappings, shared by the mapping API and the
   * OTA account API. Callers must have verified tenant/property/account access and
   * called assertCanWriteMappings. The transaction must hold the tenant and property
   * key-share locks and either lock or create the account before calling this method.
   * Call recordUpsertAudit after commit.
   *
   * `externalPropertyName: undefined` keeps the stored name; `null` clears it.
   * Status is never changed for an existing mapping (no silent reactivation).
   */
  async upsertInTx(
    tx: Prisma.TransactionClient,
    tenant: TenantContext,
    propertyId: string,
    account: { id: string; providerId: string },
    changes: PropertyMappingChanges,
  ): Promise<PropertyMappingWriteResult> {
    const existing = await tx.otaPropertyMapping.findUnique({
      where: {
        tenantId_accountId_propertyId: {
          tenantId: tenant.tenantId,
          accountId: account.id,
          propertyId,
        },
      },
      include: MAPPING_INCLUDE,
    });

    const externalPropertyId =
      changes.externalPropertyId !== undefined
        ? changes.externalPropertyId.trim()
        : existing?.externalPropertyId;
    if (!externalPropertyId) {
      throw new BadRequestException(
        existing
          ? 'externalPropertyId cannot be empty'
          : 'externalPropertyId is required to create an OTA property mapping',
      );
    }
    const externalPropertyName =
      changes.externalPropertyName !== undefined
        ? changes.externalPropertyName?.trim() || null
        : (existing?.externalPropertyName ?? null);

    if (
      existing &&
      existing.externalPropertyId === externalPropertyId &&
      existing.externalPropertyName === externalPropertyName
    ) {
      return { mapping: existing, previous: null, changed: false };
    }

    const resultingStatus = existing?.status ?? 'ACTIVE';
    if (resultingStatus === 'ACTIVE') {
      await this.assertExternalIdAvailable(
        tx,
        tenant.tenantId,
        account.providerId,
        account.id,
        externalPropertyId,
      );
    }

    const mapping = existing
      ? await tx.otaPropertyMapping.update({
          where: { id: existing.id },
          data: { externalPropertyId, externalPropertyName },
          include: MAPPING_INCLUDE,
        })
      : await tx.otaPropertyMapping.create({
          data: {
            tenantId: tenant.tenantId,
            accountId: account.id,
            propertyId,
            externalPropertyId,
            externalPropertyName,
            status: 'ACTIVE',
          },
          include: MAPPING_INCLUDE,
        });

    return {
      mapping,
      previous: existing
        ? {
            externalPropertyId: existing.externalPropertyId,
            externalPropertyName: existing.externalPropertyName,
          }
        : null,
      changed: true,
    };
  }

  async recordUpsertAudit(
    tenant: TenantContext,
    propertyId: string,
    account: { id: string; provider: { code: string } },
    result: PropertyMappingWriteResult,
    ipAddress?: string,
  ) {
    if (!result.changed) {
      return;
    }
    await this.auditService.record({
      tenantId: tenant.tenantId,
      actorUserId: tenant.userId,
      action: result.previous
        ? 'OTA_PROPERTY_MAPPING_UPDATED'
        : 'OTA_PROPERTY_MAPPING_CREATED',
      resourceType: 'OtaPropertyMapping',
      resourceId: result.mapping.id,
      metadata: {
        propertyId,
        accountId: account.id,
        providerCode: account.provider.code,
        externalPropertyId: result.mapping.externalPropertyId,
        externalPropertyName: result.mapping.externalPropertyName,
        status: result.mapping.status,
        ...(result.previous
          ? {
              previousExternalPropertyId: result.previous.externalPropertyId,
              previousExternalPropertyName: result.previous.externalPropertyName,
            }
          : {}),
      },
      ipAddress,
    });
  }

  /**
   * Route guards only see the permission of the endpoint being called, so APIs that
   * change mappings as a side effect (e.g. OTA account create/update) must call this.
   */
  assertCanWriteMappings(tenant: TenantContext) {
    if (!hasAllPermissions(tenant.role, [Permission.OTA_MAPPINGS_WRITE])) {
      throw new ForbiddenException(
        'Insufficient permissions to change OTA property mappings',
      );
    }
  }

  async setStatus(
    tenant: TenantContext,
    propertyId: string,
    accountId: string,
    status: 'ACTIVE' | 'INACTIVE',
    ipAddress?: string,
  ) {
    const account = await this.assertAccountAccess(tenant, propertyId, accountId);

    let result: { mapping: MappingWithAccount; previousStatus: string };
    try {
      result = await runOtaMappingTransaction(this.prisma, async (tx) => {
        await lockOtaMappingScope(tx, { tenantId: tenant.tenantId, propertyId, accountId });
        const existing = await tx.otaPropertyMapping.findUnique({
          where: {
            tenantId_accountId_propertyId: {
              tenantId: tenant.tenantId,
              accountId,
              propertyId,
            },
          },
          include: MAPPING_INCLUDE,
        });
        if (!existing) {
          throw new NotFoundException('OTA property mapping not found');
        }
        if (existing.status === status) {
          return { mapping: existing, previousStatus: existing.status };
        }

        if (status === 'ACTIVE') {
          await this.assertExternalIdAvailable(
            tx,
            tenant.tenantId,
            account.providerId,
            accountId,
            existing.externalPropertyId,
          );
        }

        const mapping = await tx.otaPropertyMapping.update({
          where: { id: existing.id },
          data: { status },
          include: MAPPING_INCLUDE,
        });
        return { mapping, previousStatus: existing.status };
      });
    } catch (error) {
      this.rethrowUniqueViolation(error);
      throw error;
    }

    if (result.previousStatus !== status) {
      await this.auditService.record({
        tenantId: tenant.tenantId,
        actorUserId: tenant.userId,
        action:
          status === 'ACTIVE'
            ? 'OTA_PROPERTY_MAPPING_ACTIVATED'
            : 'OTA_PROPERTY_MAPPING_DEACTIVATED',
        resourceType: 'OtaPropertyMapping',
        resourceId: result.mapping.id,
        metadata: {
          propertyId,
          accountId,
          providerCode: account.provider.code,
          externalPropertyId: result.mapping.externalPropertyId,
          previousStatus: result.previousStatus,
          status,
        },
        ipAddress,
      });
    }
    return this.toSafeMapping(result.mapping);
  }

  /**
   * Within a tenant, one external property of a provider may be ACTIVE on only one
   * MINT property. The advisory lock serialises concurrent claims of the same ID.
   */
  private async assertExternalIdAvailable(
    tx: Prisma.TransactionClient,
    tenantId: string,
    providerId: string,
    accountId: string,
    externalPropertyId: string,
  ) {
    const lockKey = `ota-property-mapping:${tenantId}:${providerId}:${externalPropertyId}`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;

    const conflict = await tx.otaPropertyMapping.findFirst({
      where: {
        tenantId,
        externalPropertyId,
        status: 'ACTIVE',
        accountId: { not: accountId },
        account: { providerId },
      },
      select: { id: true },
    });
    if (conflict) {
      throw new ConflictException(DUPLICATE_EXTERNAL_ID_MESSAGE);
    }
  }

  private rethrowUniqueViolation(error: unknown) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2002'
    ) {
      throw new ConflictException(
        'An OTA property mapping already exists for this account',
      );
    }
  }

  private findMapping(
    tenant: TenantContext,
    propertyId: string,
    accountId: string,
  ) {
    return this.prisma.otaPropertyMapping.findUnique({
      where: {
        tenantId_accountId_propertyId: {
          tenantId: tenant.tenantId,
          accountId,
          propertyId,
        },
      },
      include: MAPPING_INCLUDE,
    });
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
      select: {
        id: true,
        providerId: true,
        provider: { select: { code: true } },
      },
    });
    if (!account) {
      throw new NotFoundException('OTA channel account not found');
    }
    return account;
  }

  private toSafeMapping(mapping: MappingWithAccount) {
    return {
      id: mapping.id,
      tenantId: mapping.tenantId,
      propertyId: mapping.propertyId,
      accountId: mapping.accountId,
      accountStatus: mapping.account.status,
      provider: mapping.account.provider,
      externalPropertyId: mapping.externalPropertyId,
      externalPropertyName: mapping.externalPropertyName,
      status: mapping.status,
      createdAt: mapping.createdAt,
      updatedAt: mapping.updatedAt,
    };
  }
}
