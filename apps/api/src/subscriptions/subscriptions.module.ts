import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { SubscriptionsBootstrapService } from './subscriptions-bootstrap.service';
import { SubscriptionsController } from './subscriptions.controller';
import { SubscriptionsService } from './subscriptions.service';

@Module({
  imports: [AuthModule],
  controllers: [SubscriptionsController],
  providers: [SubscriptionsBootstrapService, SubscriptionsService],
  exports: [SubscriptionsService],
})
export class SubscriptionsModule {}

