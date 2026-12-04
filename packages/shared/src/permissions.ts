import { Permission, UserRole } from './enums';

export const ROLE_PERMISSIONS: Record<UserRole, readonly Permission[]> = {
  [UserRole.MINT_MASTER_ADMIN]: [
    Permission.PLATFORM_TENANTS_READ,
    Permission.PLATFORM_TENANTS_WRITE,
    Permission.PLATFORM_AUDIT_READ,
  ],
  [UserRole.TENANT_OWNER]: [
    Permission.USERS_READ,
    Permission.USERS_WRITE,
    Permission.PROPERTIES_READ,
    Permission.PROPERTIES_WRITE,
    Permission.ROOM_TYPES_READ,
    Permission.ROOM_TYPES_WRITE,
    Permission.INVENTORY_READ,
    Permission.INVENTORY_WRITE,
    Permission.RATES_READ,
    Permission.RATES_WRITE,
    Permission.RESERVATIONS_READ,
    Permission.RESERVATIONS_WRITE,
    Permission.SUBSCRIPTION_READ,
    Permission.SUBSCRIPTION_WRITE,
    Permission.AUDIT_READ,
    Permission.OTA_ACCOUNTS_READ,
    Permission.OTA_ACCOUNTS_WRITE,
    Permission.OTA_MAPPINGS_READ,
    Permission.OTA_MAPPINGS_WRITE,
  ],
  [UserRole.HOTEL_ADMIN]: [
    Permission.USERS_READ,
    Permission.USERS_WRITE,
    Permission.PROPERTIES_READ,
    Permission.PROPERTIES_WRITE,
    Permission.ROOM_TYPES_READ,
    Permission.ROOM_TYPES_WRITE,
    Permission.INVENTORY_READ,
    Permission.INVENTORY_WRITE,
    Permission.RATES_READ,
    Permission.RATES_WRITE,
    Permission.RESERVATIONS_READ,
    Permission.RESERVATIONS_WRITE,
    Permission.SUBSCRIPTION_READ,
    Permission.SUBSCRIPTION_WRITE,
    Permission.AUDIT_READ,
    Permission.OTA_ACCOUNTS_READ,
    Permission.OTA_ACCOUNTS_WRITE,
    Permission.OTA_MAPPINGS_READ,
    Permission.OTA_MAPPINGS_WRITE,
  ],
  [UserRole.PROPERTY_MANAGER]: [
    Permission.USERS_READ,
    Permission.PROPERTIES_READ,
    Permission.PROPERTIES_WRITE,
    Permission.ROOM_TYPES_READ,
    Permission.ROOM_TYPES_WRITE,
    Permission.INVENTORY_READ,
    Permission.INVENTORY_WRITE,
    Permission.RATES_READ,
    Permission.RATES_WRITE,
    Permission.RESERVATIONS_READ,
    Permission.RESERVATIONS_WRITE,
    Permission.SUBSCRIPTION_READ,
    Permission.OTA_ACCOUNTS_READ,
    Permission.OTA_ACCOUNTS_WRITE,
    Permission.OTA_MAPPINGS_READ,
    Permission.OTA_MAPPINGS_WRITE,
  ],
  [UserRole.REVENUE_MANAGER]: [
    Permission.PROPERTIES_READ,
    Permission.ROOM_TYPES_READ,
    Permission.INVENTORY_READ,
    Permission.RATES_READ,
    Permission.RATES_WRITE,
    Permission.RESERVATIONS_READ,
    Permission.RESERVATIONS_WRITE,
    Permission.OTA_ACCOUNTS_READ,
    Permission.OTA_MAPPINGS_READ,
  ],
  [UserRole.STAFF]: [
    Permission.PROPERTIES_READ,
    Permission.ROOM_TYPES_READ,
    Permission.INVENTORY_READ,
    Permission.RATES_READ,
    Permission.RESERVATIONS_READ,
    Permission.RESERVATIONS_WRITE,
    Permission.OTA_ACCOUNTS_READ,
    Permission.OTA_MAPPINGS_READ,
  ],
  [UserRole.VIEWER]: [
    Permission.PROPERTIES_READ,
    Permission.ROOM_TYPES_READ,
    Permission.INVENTORY_READ,
    Permission.RATES_READ,
    Permission.RESERVATIONS_READ,
    Permission.OTA_ACCOUNTS_READ,
    Permission.OTA_MAPPINGS_READ,
  ],
};

export function getRolePermissions(role: UserRole): readonly Permission[] {
  return ROLE_PERMISSIONS[role] ?? [];
}

export function hasAllPermissions(
  role: UserRole,
  required: readonly Permission[],
): boolean {
  const granted = getRolePermissions(role);
  return required.every((perm) => granted.includes(perm));
}

