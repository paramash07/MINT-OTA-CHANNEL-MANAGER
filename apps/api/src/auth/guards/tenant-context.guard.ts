import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { UserRole } from '@mint/shared';
import { AuthenticatedRequest } from '../types/auth-request.types';

@Injectable()
export class TenantContextGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const user = request.user;

    if (!user) {
      throw new ForbiddenException('Tenant context unavailable');
    }

    if (user.role === UserRole.MINT_MASTER_ADMIN || !user.tenantId || !request.tenantContext) {
      throw new ForbiddenException('This endpoint requires a hotel tenant context');
    }

    return true;
  }
}

