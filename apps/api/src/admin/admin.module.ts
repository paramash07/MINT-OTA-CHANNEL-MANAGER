import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { AdminController } from './admin.controller';
import { MasterAdminBootstrapService } from './master-admin-bootstrap.service';

@Module({
  imports: [AuthModule],
  controllers: [AdminController],
  providers: [MasterAdminBootstrapService],
})
export class AdminModule {}

