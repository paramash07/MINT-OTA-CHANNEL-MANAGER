import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantContext } from '../auth/types/auth-request.types';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class SubscriptionsService {
  constructor(private readonly prisma: PrismaService) {}

  async listPlans() {
    return this.prisma.subscriptionPlan.findMany({
      where: { isActive: true },
      orderBy: { monthlyPriceCents: 'asc' },
    });
  }

  async getTenantSubscription(tenant: TenantContext) {
    const subscription = await this.prisma.tenantSubscription.findUnique({
      where: { tenantId: tenant.tenantId },
      include: { plan: true },
    });

    if (!subscription) {
      throw new NotFoundException('Subscription record not found for tenant');
    }

    const [propertiesCount, roomTypesCount] = await Promise.all([
      this.prisma.property.count({ where: { tenantId: tenant.tenantId, isActive: true } }),
      this.prisma.roomType.count({ where: { tenantId: tenant.tenantId, isActive: true } }),
    ]);

    return {
      ...subscription,
      usage: {
        propertiesCount,
        roomTypesCount,
      },
    };
  }

  async assertCanCreateProperty(tenantId: string): Promise<void> {
    const sub = await this.prisma.tenantSubscription.findUnique({
      where: { tenantId },
      include: { plan: true },
    });
    if (!sub) {
      return;
    }
    if (sub.status === 'EXPIRED' || sub.status === 'CANCELLED') {
      throw new ForbiddenException('Active or trial subscription required to add properties');
    }
    const count = await this.prisma.property.count({ where: { tenantId, isActive: true } });
    if (count >= sub.plan.maxProperties) {
      throw new ForbiddenException(
        `Property limit reached for ${sub.plan.name} plan (${sub.plan.maxProperties})`,
      );
    }
  }

  async assertCanCreateRoomType(tenantId: string): Promise<void> {
    const sub = await this.prisma.tenantSubscription.findUnique({
      where: { tenantId },
      include: { plan: true },
    });
    if (!sub) {
      return;
    }
    if (sub.status === 'EXPIRED' || sub.status === 'CANCELLED') {
      throw new ForbiddenException('Active or trial subscription required to add room types');
    }
    const count = await this.prisma.roomType.count({ where: { tenantId, isActive: true } });
    if (count >= sub.plan.maxRoomTypes) {
      throw new ForbiddenException(
        `Room type limit reached for ${sub.plan.name} plan (${sub.plan.maxRoomTypes})`,
      );
    }
  }
}

