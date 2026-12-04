import {
  OtaChannel,
  Permission,
  PropertyType,
  ReservationEventType,
  ReservationSource,
  ReservationStatus,
  UserRole,
  createPropertySchema,
  createRoomTypeSchema,
  hasAllPermissions,
} from './index';

describe('@mint/shared contracts', () => {
  it('exposes all 6 target OTA channels', () => {
    expect(Object.values(OtaChannel)).toEqual([
      'BOOKING_COM',
      'MAKEMYTRIP',
      'GOIBIBO',
      'AGODA',
      'EXPEDIA',
      'AIRBNB',
    ]);
  });

  it('validates property creation payload and normalizes currency', () => {
    const parsed = createPropertySchema.parse({
      name: 'MINT Grand Resort',
      propertyType: PropertyType.RESORT,
      timezone: 'Asia/Kolkata',
      currency: 'inr',
      countryCode: 'in',
      city: 'Goa',
    });

    expect(parsed.currency).toBe('INR');
    expect(parsed.countryCode).toBe('IN');
  });

  it('rejects invalid room type physical room count', () => {
    const result = createRoomTypeSchema.safeParse({
      code: 'DLX',
      name: 'Deluxe King',
      totalPhysicalRooms: 0,
      defaultBaseRate: 4500,
    });

    expect(result.success).toBe(false);
  });

  it('includes MINT_MASTER_ADMIN in UserRole', () => {
    expect(UserRole.MINT_MASTER_ADMIN).toBe('MINT_MASTER_ADMIN');
  });

  it('enforces Phase 7A reservation RBAC permissions', () => {
    expect(Object.values(ReservationSource)).toContain('DIRECT');
    expect(Object.values(ReservationStatus)).toContain('CONFIRMED');
    expect(Object.values(ReservationEventType)).toEqual(['NEW', 'MODIFY', 'CANCEL']);

    expect(
      hasAllPermissions(UserRole.STAFF, [
        Permission.RESERVATIONS_READ,
        Permission.RESERVATIONS_WRITE,
      ]),
    ).toBe(true);
    expect(hasAllPermissions(UserRole.VIEWER, [Permission.RESERVATIONS_READ])).toBe(true);
    expect(hasAllPermissions(UserRole.VIEWER, [Permission.RESERVATIONS_WRITE])).toBe(false);
    expect(hasAllPermissions(UserRole.MINT_MASTER_ADMIN, [Permission.RESERVATIONS_READ])).toBe(
      false,
    );
  });

  it('restricts OTA account writes to management roles', () => {
    expect(
      hasAllPermissions(UserRole.TENANT_OWNER, [Permission.OTA_ACCOUNTS_WRITE]),
    ).toBe(true);
    expect(
      hasAllPermissions(UserRole.PROPERTY_MANAGER, [Permission.OTA_ACCOUNTS_WRITE]),
    ).toBe(true);
    expect(
      hasAllPermissions(UserRole.STAFF, [Permission.OTA_ACCOUNTS_WRITE]),
    ).toBe(false);
    expect(
      hasAllPermissions(UserRole.VIEWER, [Permission.OTA_ACCOUNTS_READ]),
    ).toBe(true);
  });

  it('keeps OTA mapping permissions separate from OTA account permissions', () => {
    expect(Permission.OTA_MAPPINGS_WRITE).not.toBe(Permission.OTA_ACCOUNTS_WRITE);
    for (const role of [
      UserRole.TENANT_OWNER,
      UserRole.HOTEL_ADMIN,
      UserRole.PROPERTY_MANAGER,
    ]) {
      expect(
        hasAllPermissions(role, [
          Permission.OTA_MAPPINGS_READ,
          Permission.OTA_MAPPINGS_WRITE,
        ]),
      ).toBe(true);
    }
    for (const role of [UserRole.REVENUE_MANAGER, UserRole.STAFF, UserRole.VIEWER]) {
      expect(hasAllPermissions(role, [Permission.OTA_MAPPINGS_READ])).toBe(true);
      expect(hasAllPermissions(role, [Permission.OTA_MAPPINGS_WRITE])).toBe(false);
    }
    expect(
      hasAllPermissions(UserRole.MINT_MASTER_ADMIN, [Permission.OTA_MAPPINGS_READ]),
    ).toBe(false);
  });
});

