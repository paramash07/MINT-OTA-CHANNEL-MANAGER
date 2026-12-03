import { Controller, Get, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Permission } from '@mint/shared';
import { CurrentTenant } from '../auth/decorators/current-user.decorator';
import { RequirePermissions } from '../auth/decorators/permissions.decorator';
import { Public } from '../auth/decorators/public.decorator';
import { TenantContextGuard } from '../auth/guards/tenant-context.guard';
import { TenantContext } from '../auth/types/auth-request.types';
import { SubscriptionsService } from './subscriptions.service';

@ApiTags('Subscriptions')
@Controller('subscription')
export class SubscriptionsController {
  constructor(private readonly subscriptionsService: SubscriptionsService) {}

  @Public()
  @Get('plans')
  @ApiOperation({ summary: 'List available MINT subscription plans (provider-independent)' })
  listPlans() {
    return this.subscriptionsService.listPlans();
  }

  @Get()
  @ApiBearerAuth()
  @UseGuards(TenantContextGuard)
  @RequirePermissions(Permission.SUBSCRIPTION_READ)
  @ApiOperation({ summary: 'Get authenticated tenant subscription status and usage limits' })
  getTenantSubscription(@CurrentTenant() tenant: TenantContext) {
    return this.subscriptionsService.getTenantSubscription(tenant);
  }
}

