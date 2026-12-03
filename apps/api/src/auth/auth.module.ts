import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { RolesGuard } from './guards/roles.guard';
import { TenantContextGuard } from './guards/tenant-context.guard';
import { LoginRateLimiterService } from './login-rate-limiter.service';
import { PasswordService } from './password.service';

@Module({
  imports: [JwtModule.register({})],
  controllers: [AuthController],
  providers: [
    AuthService,
    PasswordService,
    LoginRateLimiterService,
    JwtAuthGuard,
    RolesGuard,
    TenantContextGuard,
  ],
  exports: [
    AuthService,
    PasswordService,
    JwtModule,
    JwtAuthGuard,
    RolesGuard,
    TenantContextGuard,
  ],
})
export class AuthModule {}

