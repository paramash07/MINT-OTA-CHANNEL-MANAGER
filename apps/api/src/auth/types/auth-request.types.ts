import { Permission, UserRole } from '@mint/shared';
import { Request } from 'express';

export interface AuthenticatedUser {
  id: string;
  tenantId: string | null;
  email: string;
  fullName: string;
  role: UserRole;
  propertyIds: string[];
  permissions: readonly Permission[];
}

export interface TenantContext {
  tenantId: string;
  userId: string;
  role: UserRole;
  propertyIds: string[];
}

export interface AuthenticatedRequest extends Request {
  user?: AuthenticatedUser;
  tenantContext?: TenantContext;
}

