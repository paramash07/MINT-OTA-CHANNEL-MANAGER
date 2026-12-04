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
  OtaAccountRatePlanMappingQueryDto,
  OtaRatePlanMappingQueryDto,
  UpsertOtaRatePlanMappingDto,
} from './dto/ota-rate-plan-mappings.dto';

const RELATED_RECORDS_INCLUDE = {
  roomType: { select: { id: true, code: true, name: true, isActive: true } },
  ratePlan: {
    select: {
      id: true,
      code: true,
      name: true,
      roomTypeId: true,
      mealPlan: true,
      isRefundable: true,
      isActive: true,
    },
  },
  roomMapping: {
    select: { id: true, externalRoomId: true, externalRoomName: true, status: true },
  },
} satisfies Prisma.OtaRatePlanMappingInclude;

// The property mapping is read for syncReadiness and is filtered to the path's property,
// rather than relying on the account-property foreign key to imply a single row.
const ratePlanMappingInclude = (propertyId: string) =>
  ({
    account: {
      select: {
        id: true,
        status: true,
        provider: { select: { id: true, code: true, name: true } },
        propertyMappings: { where: { propertyId }, select: { status: true } },
      },
    },
    ...RELATED_RECORDS_INCLUDE,
  }) satisfies Prisma.OtaRatePlanMappingInclude;

type RatePlanMappingWithRelations = Prisma.OtaRatePlanMappingGetPayload<{
  include: ReturnType<typeof ratePlanMappingInclude>;
}>;

export type SyncReadinessBlocker =
  | 'MAPPING_INACTIVE'
  | 'MAPPING_INVALID'
  | 'ACCOUNT_NOT_CONNECTED'
  | 'PROPERTY_MAPPING_INACTIVE'
  | 'ROOM_MAPPING_INACTIVE'
  | 'ROOM_TYPE_INACTIVE'
  | 'RATE_PLAN_INACTIVE';

export const EXTERNAL_RATE_PLAN_TAKEN_MESSAGE =
  'This external rate plan ID is already used by another rate-plan mapping on this OTA account (including inactive mappings)';
export const PAIR_TAKEN_MESSAGE =
  'A rate-plan mapping already exists for this room type and rate plan on this OTA account';

@Injectable()
export class OtaRatePlanMappingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  async listForProperty(
    tenant: TenantContext,
    propertyId: string,
    query: OtaRatePlanMappingQueryDto,
  ) {
    this.assertPermission(tenant, Permission.OTA_MAPPINGS_READ);
    await this.assertPropertyAccess(tenant, propertyId);
    return this.list(tenant, propertyId, query.accountId, query);
  }

  async listForAccount(
    tenant: TenantContext,
    propertyId: string,
    accountId: string,
    query: OtaAccountRatePlanMappingQueryDto,
  ) {
    this.assertPermission(tenant, Permission.OTA_MAPPINGS_READ);
    await this.assertAccountAccess(tenant, propertyId, accountId);
    return this.list(tenant, propertyId, accountId, query);
  }

  async getMapping(
    tenant: TenantContext,
    propertyId: string,
    accountId: string,
    roomTypeId: string,
    ratePlanId: string,
  ) {
    this.assertPermission(tenant, Permission.OTA_MAPPINGS_READ);
    await this.assertAccountAccess(tenant, propertyId, accountId);
    const mapping = await this.prisma.otaRatePlanMapping.findFirst({
      where: { tenantId: tenant.tenantId, propertyId, accountId, roomTypeId, ratePlanId },
      include: ratePlanMappingInclude(propertyId),
    });
    if (!mapping) {
      throw new NotFoundException('OTA rate-plan mapping not found');
    }
    return this.toSafeMapping(mapping);
  }

  /**
   * Creates the (room type, rate plan) mapping on this account (as ACTIVE) or replaces
   * its external identity. An existing mapping keeps its status (no silent reactivation).
   */
  async upsertMapping(
    tenant: TenantContext,
    propertyId: string,
    accountId: string,
    roomTypeId: string,
    ratePlanId: string,
    dto: UpsertOtaRatePlanMappingDto,
    ipAddress?: string,
  ) {
    this.assertPermission(tenant, Permission.OTA_MAPPINGS_WRITE);
    const account = await this.assertAccountAccess(tenant, propertyId, accountId);
    const { roomType, ratePlan } = await this.assertRoomTypeAndRatePlan(
      tenant,
      propertyId,
      roomTypeId,
      ratePlanId,
    );
    const externalRatePlanId = dto.externalRatePlanId.trim();
    const externalRatePlanName = dto.externalRatePlanName?.trim() || null;

    let result: {
      mapping: RatePlanMappingWithRelations;
      previous: { externalRatePlanId: string; externalRatePlanName: string | null } | null;
      changed: boolean;
    };
    try {
      result = await this.prisma.$transaction(async (tx) => {
        const existing = await tx.otaRatePlanMapping.findUnique({
          where: {
            tenantId_accountId_roomTypeId_ratePlanId: {
              tenantId: tenant.tenantId,
              accountId,
              roomTypeId,
              ratePlanId,
            },
          },
          include: ratePlanMappingInclude(propertyId),
        });

        if (
          existing &&
          existing.externalRatePlanId === externalRatePlanId &&
          existing.externalRatePlanName === externalRatePlanName
        ) {
          return { mapping: existing, previous: null, changed: false };
        }

        if (!existing) {
          await this.assertActivationPrerequisites(
            tx,
            tenant,
            propertyId,
            accountId,
            roomType,
            ratePlan,
          );
        }

        const taken = await tx.otaRatePlanMapping.findFirst({
          where: {
            tenantId: tenant.tenantId,
            accountId,
            externalRatePlanId,
            ...(existing ? { id: { not: existing.id } } : {}),
          },
          select: { id: true },
        });
        if (taken) {
          throw new ConflictException(EXTERNAL_RATE_PLAN_TAKEN_MESSAGE);
        }

        const mapping = existing
          ? await tx.otaRatePlanMapping.update({
              where: { id: existing.id },
              data: { externalRatePlanId, externalRatePlanName },
              include: ratePlanMappingInclude(propertyId),
            })
          : await tx.otaRatePlanMapping.create({
              data: {
                tenantId: tenant.tenantId,
                accountId,
                propertyId,
                roomTypeId,
                ratePlanId,
                externalRatePlanId,
                externalRatePlanName,
                status: 'ACTIVE',
              },
              include: ratePlanMappingInclude(propertyId),
            });

        return {
          mapping,
          previous: existing
            ? {
                externalRatePlanId: existing.externalRatePlanId,
                externalRatePlanName: existing.externalRatePlanName,
              }
            : null,
          changed: true,
        };
      });
    } catch (error) {
      this.rethrowKnownWriteError(error);
      throw error;
    }

    if (result.changed) {
      await this.auditService.record({
        tenantId: tenant.tenantId,
        actorUserId: tenant.userId,
        action: result.previous
          ? 'OTA_RATE_PLAN_MAPPING_UPDATED'
          : 'OTA_RATE_PLAN_MAPPING_CREATED',
        resourceType: 'OtaRatePlanMapping',
        resourceId: result.mapping.id,
        metadata: {
          ...this.auditContext(propertyId, account, result.mapping),
          externalRatePlanName,
          status: result.mapping.status,
          ...(result.previous
            ? {
                previousExternalRatePlanId: result.previous.externalRatePlanId,
                previousExternalRatePlanName: result.previous.externalRatePlanName,
              }
            : {}),
        },
        ipAddress,
      });
    }
    return this.toSafeMapping(result.mapping);
  }

  async setStatus(
    tenant: TenantContext,
    propertyId: string,
    accountId: string,
    roomTypeId: string,
    ratePlanId: string,
    status: 'ACTIVE' | 'INACTIVE',
    ipAddress?: string,
  ) {
    this.assertPermission(tenant, Permission.OTA_MAPPINGS_WRITE);
    const account = await this.assertAccountAccess(tenant, propertyId, accountId);

    let result: { mapping: RatePlanMappingWithRelations; previousStatus: string };
    try {
      result = await this.prisma.$transaction(async (tx) => {
        const existing = await tx.otaRatePlanMapping.findUnique({
          where: {
            tenantId_accountId_roomTypeId_ratePlanId: {
              tenantId: tenant.tenantId,
              accountId,
              roomTypeId,
              ratePlanId,
            },
          },
          include: ratePlanMappingInclude(propertyId),
        });
        if (!existing || existing.propertyId !== propertyId) {
          throw new NotFoundException('OTA rate-plan mapping not found');
        }
        if (existing.status === status) {
          return { mapping: existing, previousStatus: existing.status };
        }

        if (status === 'ACTIVE') {
          await this.assertActivationPrerequisites(
            tx,
            tenant,
            propertyId,
            accountId,
            existing.roomType,
            existing.ratePlan,
          );
        }

        const mapping = await tx.otaRatePlanMapping.update({
          where: { id: existing.id },
          data: { status },
          include: ratePlanMappingInclude(propertyId),
        });
        return { mapping, previousStatus: existing.status };
      });
    } catch (error) {
      this.rethrowKnownWriteError(error);
      throw error;
    }

    if (result.previousStatus !== status) {
      await this.auditService.record({
        tenantId: tenant.tenantId,
        actorUserId: tenant.userId,
        action:
          status === 'ACTIVE'
            ? 'OTA_RATE_PLAN_MAPPING_ACTIVATED'
            : 'OTA_RATE_PLAN_MAPPING_DEACTIVATED',
        resourceType: 'OtaRatePlanMapping',
        resourceId: result.mapping.id,
        metadata: {
          ...this.auditContext(propertyId, account, result.mapping),
          previousStatus: result.previousStatus,
          status,
        },
        ipAddress,
      });
    }
    return this.toSafeMapping(result.mapping);
  }

  private async list(
    tenant: TenantContext,
    propertyId: string,
    accountId: string | undefined,
    query: OtaAccountRatePlanMappingQueryDto,
  ) {
    const mappings = await this.prisma.otaRatePlanMapping.findMany({
      where: {
        tenantId: tenant.tenantId,
        propertyId,
        ...(accountId ? { accountId } : {}),
        ...(query.roomTypeId ? { roomTypeId: query.roomTypeId } : {}),
        ...(query.ratePlanId ? { ratePlanId: query.ratePlanId } : {}),
        ...(query.status ? { status: query.status } : {}),
      },
      include: ratePlanMappingInclude(propertyId),
      orderBy: [{ accountId: 'asc' }, { createdAt: 'asc' }],
    });
    return mappings.map((mapping) => this.toSafeMapping(mapping));
  }

  /** Route guards are the first line; this keeps the rule if the service is reused. */
  private assertPermission(tenant: TenantContext, permission: Permission) {
    if (!hasAllPermissions(tenant.role, [permission])) {
      throw new ForbiddenException(
        permission === Permission.OTA_MAPPINGS_WRITE
          ? 'Insufficient permissions to change OTA rate-plan mappings'
          : 'Insufficient permissions to view OTA rate-plan mappings',
      );
    }
  }

  /**
   * Creating or reactivating a mapping requires everything it depends on to be live:
   * the room type, the rate plan, the account's property mapping and its room mapping.
   */
  private async assertActivationPrerequisites(
    tx: Prisma.TransactionClient,
    tenant: TenantContext,
    propertyId: string,
    accountId: string,
    roomType: { id: string; isActive: boolean },
    ratePlan: { isActive: boolean },
  ) {
    if (!roomType.isActive) {
      throw new ConflictException(
        'Inactive room types cannot be mapped or reactivated',
      );
    }
    if (!ratePlan.isActive) {
      throw new ConflictException(
        'Inactive rate plans cannot be mapped or reactivated',
      );
    }

    const [propertyMapping, roomMapping] = await Promise.all([
      tx.otaPropertyMapping.findUnique({
        where: {
          tenantId_accountId_propertyId: {
            tenantId: tenant.tenantId,
            accountId,
            propertyId,
          },
        },
        select: { status: true },
      }),
      tx.otaRoomMapping.findUnique({
        where: {
          tenantId_accountId_roomTypeId: {
            tenantId: tenant.tenantId,
            accountId,
            roomTypeId: roomType.id,
          },
        },
        select: { status: true },
      }),
    ]);
    if (propertyMapping?.status !== 'ACTIVE') {
      throw new ConflictException(
        'The OTA account needs an ACTIVE property mapping before rate-plan mappings can be created or reactivated',
      );
    }
    if (roomMapping?.status !== 'ACTIVE') {
      throw new ConflictException(
        'The room type needs an ACTIVE room mapping on this OTA account before rate-plan mappings can be created or reactivated',
      );
    }
  }

  private rethrowKnownWriteError(error: unknown) {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError)) {
      return;
    }
    if (error.code === 'P2002') {
      const target = JSON.stringify(error.meta?.target ?? '');
      throw new ConflictException(
        target.includes('externalRatePlanId')
          ? EXTERNAL_RATE_PLAN_TAKEN_MESSAGE
          : PAIR_TAKEN_MESSAGE,
      );
    }
    if (error.code === 'P2003') {
      throw new ConflictException(
        'The room type needs a room mapping on this OTA account before rate-plan mappings can be created',
      );
    }
    if (error.code === 'P2034') {
      throw new ConflictException(
        'The rate-plan mapping was changed concurrently; retry the request',
      );
    }
  }

  private async assertRoomTypeAndRatePlan(
    tenant: TenantContext,
    propertyId: string,
    roomTypeId: string,
    ratePlanId: string,
  ) {
    const [roomType, ratePlan] = await Promise.all([
      this.prisma.roomType.findFirst({
        where: { id: roomTypeId, tenantId: tenant.tenantId, propertyId },
        select: { id: true, code: true, isActive: true },
      }),
      this.prisma.ratePlan.findFirst({
        where: { id: ratePlanId, tenantId: tenant.tenantId, propertyId },
        select: { id: true, code: true, roomTypeId: true, isActive: true },
      }),
    ]);
    if (!roomType) {
      throw new NotFoundException('Room type not found');
    }
    if (!ratePlan) {
      throw new NotFoundException('Rate plan not found');
    }
    // Same rule as the rates module: a rate plan without a room type applies to all.
    if (ratePlan.roomTypeId && ratePlan.roomTypeId !== roomType.id) {
      throw new BadRequestException(
        'Rate plan is not associated with the selected room type',
      );
    }
    return { roomType, ratePlan };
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

  private auditContext(
    propertyId: string,
    account: { id: string; provider: { code: string } },
    mapping: RatePlanMappingWithRelations,
  ) {
    return {
      propertyId,
      accountId: account.id,
      providerCode: account.provider.code,
      roomTypeId: mapping.roomTypeId,
      roomTypeCode: mapping.roomType.code,
      ratePlanId: mapping.ratePlanId,
      ratePlanCode: mapping.ratePlan.code,
      externalRoomId: mapping.roomMapping.externalRoomId,
      externalRatePlanId: mapping.externalRatePlanId,
    };
  }

  /**
   * Read-only view of whether a future sync could publish this mapping. Other modules'
   * lifecycle changes are not cascaded into mapping status; they surface here instead.
   */
  private syncReadiness(mapping: RatePlanMappingWithRelations) {
    const blockers: SyncReadinessBlocker[] = [];
    if (mapping.status === 'INACTIVE') blockers.push('MAPPING_INACTIVE');
    if (mapping.status === 'INVALID') blockers.push('MAPPING_INVALID');
    if (mapping.account.status !== 'CONNECTED') blockers.push('ACCOUNT_NOT_CONNECTED');
    if (mapping.account.propertyMappings[0]?.status !== 'ACTIVE') {
      blockers.push('PROPERTY_MAPPING_INACTIVE');
    }
    if (mapping.roomMapping.status !== 'ACTIVE') blockers.push('ROOM_MAPPING_INACTIVE');
    if (!mapping.roomType.isActive) blockers.push('ROOM_TYPE_INACTIVE');
    if (!mapping.ratePlan.isActive) blockers.push('RATE_PLAN_INACTIVE');
    return { ready: blockers.length === 0, blockers };
  }

  private toSafeMapping(mapping: RatePlanMappingWithRelations) {
    return {
      id: mapping.id,
      tenantId: mapping.tenantId,
      propertyId: mapping.propertyId,
      accountId: mapping.accountId,
      accountStatus: mapping.account.status,
      provider: mapping.account.provider,
      roomType: mapping.roomType,
      ratePlan: mapping.ratePlan,
      roomMapping: mapping.roomMapping,
      externalRatePlanId: mapping.externalRatePlanId,
      externalRatePlanName: mapping.externalRatePlanName,
      status: mapping.status,
      syncReadiness: this.syncReadiness(mapping),
      createdAt: mapping.createdAt,
      updatedAt: mapping.updatedAt,
    };
  }
}
