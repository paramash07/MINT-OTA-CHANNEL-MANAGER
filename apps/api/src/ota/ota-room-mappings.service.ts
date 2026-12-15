import { lockOtaMappingScope, runOtaMappingTransaction } from './ota-mapping-transaction';
import {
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
  OtaAccountRoomMappingQueryDto,
  OtaRoomMappingQueryDto,
  UpsertOtaRoomMappingDto,
} from './dto/ota-room-mappings.dto';

const ROOM_MAPPING_INCLUDE = {
  account: {
    select: {
      id: true,
      status: true,
      provider: { select: { id: true, code: true, name: true } },
    },
  },
  roomType: { select: { id: true, code: true, name: true, isActive: true } },
} satisfies Prisma.OtaRoomMappingInclude;

type RoomMappingWithRelations = Prisma.OtaRoomMappingGetPayload<{
  include: typeof ROOM_MAPPING_INCLUDE;
}>;

type AccessibleAccount = {
  id: string;
  providerId: string;
  provider: { code: string };
};

const EXTERNAL_ROOM_TAKEN_MESSAGE =
  'This external room ID is already used by another room mapping on this OTA account (including inactive mappings)';
const ROOM_TYPE_TAKEN_MESSAGE =
  'A room mapping already exists for this room type on this OTA account';

@Injectable()
export class OtaRoomMappingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  async listForProperty(
    tenant: TenantContext,
    propertyId: string,
    query: OtaRoomMappingQueryDto,
  ) {
    await this.assertPropertyAccess(tenant, propertyId);
    return this.list(tenant, propertyId, query.accountId, query);
  }

  async listForAccount(
    tenant: TenantContext,
    propertyId: string,
    accountId: string,
    query: OtaAccountRoomMappingQueryDto,
  ) {
    await this.assertAccountAccess(tenant, propertyId, accountId);
    return this.list(tenant, propertyId, accountId, query);
  }

  async getMapping(
    tenant: TenantContext,
    propertyId: string,
    accountId: string,
    roomTypeId: string,
  ) {
    await this.assertAccountAccess(tenant, propertyId, accountId);
    const mapping = await this.prisma.otaRoomMapping.findFirst({
      where: { tenantId: tenant.tenantId, propertyId, accountId, roomTypeId },
      include: ROOM_MAPPING_INCLUDE,
    });
    if (!mapping) {
      throw new NotFoundException('OTA room mapping not found');
    }
    return this.toSafeMapping(mapping);
  }

  /**
   * Creates the room type's mapping on this account (as ACTIVE) or replaces its
   * external identity. An existing mapping keeps its status (no silent reactivation).
   */
  async upsertMapping(
    tenant: TenantContext,
    propertyId: string,
    accountId: string,
    roomTypeId: string,
    dto: UpsertOtaRoomMappingDto,
    ipAddress?: string,
  ) {
    const account = await this.assertAccountAccess(tenant, propertyId, accountId);
    this.assertCanWriteMappings(tenant);
    const roomType = await this.assertRoomType(tenant, propertyId, roomTypeId);
    const externalRoomId = dto.externalRoomId.trim();
    const externalRoomName = dto.externalRoomName?.trim() || null;

    let result: {
      mapping: RoomMappingWithRelations;
      previous: { externalRoomId: string; externalRoomName: string | null } | null;
      changed: boolean;
    };
    try {
      result = await runOtaMappingTransaction(this.prisma, async (tx) => {
        await lockOtaMappingScope(tx, { tenantId: tenant.tenantId, propertyId, accountId });
        const existing = await tx.otaRoomMapping.findUnique({
          where: {
            tenantId_accountId_roomTypeId: {
              tenantId: tenant.tenantId,
              accountId,
              roomTypeId,
            },
          },
          include: ROOM_MAPPING_INCLUDE,
        });

        if (
          existing &&
          existing.externalRoomId === externalRoomId &&
          existing.externalRoomName === externalRoomName
        ) {
          return { mapping: existing, previous: null, changed: false };
        }

        if (!existing) {
          this.assertRoomTypeActive(roomType);
          await this.assertActivePropertyMapping(tx, tenant, propertyId, accountId);
        }

        const taken = await tx.otaRoomMapping.findFirst({
          where: {
            tenantId: tenant.tenantId,
            accountId,
            externalRoomId,
            roomTypeId: { not: roomTypeId },
          },
          select: { id: true },
        });
        if (taken) {
          throw new ConflictException(EXTERNAL_ROOM_TAKEN_MESSAGE);
        }

        const mapping = existing
          ? await tx.otaRoomMapping.update({
              where: { id: existing.id },
              data: { externalRoomId, externalRoomName },
              include: ROOM_MAPPING_INCLUDE,
            })
          : await tx.otaRoomMapping.create({
              data: {
                tenantId: tenant.tenantId,
                accountId,
                propertyId,
                roomTypeId,
                externalRoomId,
                externalRoomName,
                status: 'ACTIVE',
              },
              include: ROOM_MAPPING_INCLUDE,
            });

        return {
          mapping,
          previous: existing
            ? {
                externalRoomId: existing.externalRoomId,
                externalRoomName: existing.externalRoomName,
              }
            : null,
          changed: true,
        };
      });
    } catch (error) {
      this.rethrowUniqueViolation(error);
      throw error;
    }

    if (result.changed) {
      await this.auditService.record({
        tenantId: tenant.tenantId,
        actorUserId: tenant.userId,
        action: result.previous
          ? 'OTA_ROOM_MAPPING_UPDATED'
          : 'OTA_ROOM_MAPPING_CREATED',
        resourceType: 'OtaRoomMapping',
        resourceId: result.mapping.id,
        metadata: {
          propertyId,
          accountId,
          providerCode: account.provider.code,
          roomTypeId,
          roomTypeCode: roomType.code,
          externalRoomId,
          externalRoomName,
          status: result.mapping.status,
          ...(result.previous
            ? {
                previousExternalRoomId: result.previous.externalRoomId,
                previousExternalRoomName: result.previous.externalRoomName,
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
    status: 'ACTIVE' | 'INACTIVE',
    ipAddress?: string,
  ) {
    const account = await this.assertAccountAccess(tenant, propertyId, accountId);
    this.assertCanWriteMappings(tenant);

    const result = await runOtaMappingTransaction(this.prisma, async (tx) => {
      await lockOtaMappingScope(tx, { tenantId: tenant.tenantId, propertyId, accountId });
      const existing = await tx.otaRoomMapping.findUnique({
        where: {
          tenantId_accountId_roomTypeId: {
            tenantId: tenant.tenantId,
            accountId,
            roomTypeId,
          },
        },
        include: ROOM_MAPPING_INCLUDE,
      });
      if (!existing || existing.propertyId !== propertyId) {
        throw new NotFoundException('OTA room mapping not found');
      }
      if (existing.status === status) {
        return { mapping: existing, previousStatus: existing.status };
      }

      if (status === 'ACTIVE') {
        this.assertRoomTypeActive(existing.roomType);
        await this.assertActivePropertyMapping(tx, tenant, propertyId, accountId);
      }

      const mapping = await tx.otaRoomMapping.update({
        where: { id: existing.id },
        data: { status },
        include: ROOM_MAPPING_INCLUDE,
      });
      return { mapping, previousStatus: existing.status };
    });

    if (result.previousStatus !== status) {
      await this.auditService.record({
        tenantId: tenant.tenantId,
        actorUserId: tenant.userId,
        action:
          status === 'ACTIVE'
            ? 'OTA_ROOM_MAPPING_ACTIVATED'
            : 'OTA_ROOM_MAPPING_DEACTIVATED',
        resourceType: 'OtaRoomMapping',
        resourceId: result.mapping.id,
        metadata: {
          propertyId,
          accountId,
          providerCode: account.provider.code,
          roomTypeId,
          roomTypeCode: result.mapping.roomType.code,
          externalRoomId: result.mapping.externalRoomId,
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
    query: OtaAccountRoomMappingQueryDto,
  ) {
    const mappings = await this.prisma.otaRoomMapping.findMany({
      where: {
        tenantId: tenant.tenantId,
        propertyId,
        ...(accountId ? { accountId } : {}),
        ...(query.roomTypeId ? { roomTypeId: query.roomTypeId } : {}),
        ...(query.status ? { status: query.status } : {}),
      },
      include: ROOM_MAPPING_INCLUDE,
      orderBy: [{ accountId: 'asc' }, { createdAt: 'asc' }],
    });
    return mappings.map((mapping) => this.toSafeMapping(mapping));
  }

  /** Route guards are the first line; this keeps the rule if the service is reused. */
  private assertCanWriteMappings(tenant: TenantContext) {
    if (!hasAllPermissions(tenant.role, [Permission.OTA_MAPPINGS_WRITE])) {
      throw new ForbiddenException(
        'Insufficient permissions to change OTA room mappings',
      );
    }
  }

  private assertRoomTypeActive(roomType: { isActive: boolean }) {
    if (!roomType.isActive) {
      throw new ConflictException(
        'Inactive room types cannot be mapped or reactivated',
      );
    }
  }

  /** Room mappings are only meaningful once the account's OTA property is mapped. */
  private async assertActivePropertyMapping(
    tx: Prisma.TransactionClient,
    tenant: TenantContext,
    propertyId: string,
    accountId: string,
  ) {
    const propertyMapping = await tx.otaPropertyMapping.findUnique({
      where: {
        tenantId_accountId_propertyId: {
          tenantId: tenant.tenantId,
          accountId,
          propertyId,
        },
      },
      select: { status: true },
    });
    if (propertyMapping?.status !== 'ACTIVE') {
      throw new ConflictException(
        'The OTA account needs an ACTIVE property mapping before room mappings can be created or reactivated',
      );
    }
  }

  private rethrowUniqueViolation(error: unknown) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2002'
    ) {
      const target = JSON.stringify(error.meta?.target ?? '');
      throw new ConflictException(
        target.includes('externalRoomId')
          ? EXTERNAL_ROOM_TAKEN_MESSAGE
          : ROOM_TYPE_TAKEN_MESSAGE,
      );
    }
  }

  private async assertRoomType(
    tenant: TenantContext,
    propertyId: string,
    roomTypeId: string,
  ) {
    const roomType = await this.prisma.roomType.findFirst({
      where: { id: roomTypeId, tenantId: tenant.tenantId, propertyId },
      select: { id: true, code: true, isActive: true },
    });
    if (!roomType) {
      throw new NotFoundException('Room type not found');
    }
    return roomType;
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
  ): Promise<AccessibleAccount> {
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

  private toSafeMapping(mapping: RoomMappingWithRelations) {
    return {
      id: mapping.id,
      tenantId: mapping.tenantId,
      propertyId: mapping.propertyId,
      accountId: mapping.accountId,
      accountStatus: mapping.account.status,
      provider: mapping.account.provider,
      roomType: mapping.roomType,
      externalRoomId: mapping.externalRoomId,
      externalRoomName: mapping.externalRoomName,
      status: mapping.status,
      createdAt: mapping.createdAt,
      updatedAt: mapping.updatedAt,
    };
  }
}
