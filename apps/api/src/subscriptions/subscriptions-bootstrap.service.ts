import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { SubscriptionTier } from '@mint/shared';
import { PrismaService } from '../prisma/prisma.service';

const DEFAULT_PLANS = [
  {
    code: SubscriptionTier.STARTER,
    name: 'Starter',
    maxProperties: 2,
    maxRoomTypes: 20,
    monthlyPriceCents: 299900,
    yearlyPriceCents: 2999000,
    currency: 'INR',
    featuresJson: { otaChannels: 3, revenueManagement: false, prioritySupport: false },
  },
  {
    code: SubscriptionTier.GROWTH,
    name: 'Growth',
    maxProperties: 10,
    maxRoomTypes: 150,
    monthlyPriceCents: 799900,
    yearlyPriceCents: 7999000,
    currency: 'INR',
    featuresJson: { otaChannels: 6, revenueManagement: true, prioritySupport: true },
  },
  {
    code: SubscriptionTier.ENTERPRISE,
    name: 'Enterprise',
    maxProperties: 100,
    maxRoomTypes: 2000,
    monthlyPriceCents: 1999900,
    yearlyPriceCents: 19999000,
    currency: 'INR',
    featuresJson: { otaChannels: 6, revenueManagement: true, dedicatedAccountManager: true },
  },
];

@Injectable()
export class SubscriptionsBootstrapService implements OnModuleInit {
  private readonly logger = new Logger(SubscriptionsBootstrapService.name);

  constructor(private readonly prisma: PrismaService) {}

  async onModuleInit(): Promise<void> {
    try {
      for (const plan of DEFAULT_PLANS) {
        await this.prisma.subscriptionPlan.upsert({
          where: { code: plan.code },
          update: {},
          create: plan,
        });
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Plan bootstrap skipped';
      this.logger.warn(`Subscription plan bootstrap skipped: ${msg}`);
    }
  }
}

