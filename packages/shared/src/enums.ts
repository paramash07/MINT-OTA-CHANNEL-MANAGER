export enum UserRole {
  MINT_MASTER_ADMIN = 'MINT_MASTER_ADMIN',
  TENANT_OWNER = 'TENANT_OWNER',
  HOTEL_ADMIN = 'HOTEL_ADMIN',
  PROPERTY_MANAGER = 'PROPERTY_MANAGER',
  REVENUE_MANAGER = 'REVENUE_MANAGER',
  STAFF = 'STAFF',
  VIEWER = 'VIEWER',
}

export enum Permission {
  PLATFORM_TENANTS_READ = 'platform:tenants:read',
  PLATFORM_TENANTS_WRITE = 'platform:tenants:write',
  PLATFORM_AUDIT_READ = 'platform:audit:read',
  USERS_READ = 'users:read',
  USERS_WRITE = 'users:write',
  PROPERTIES_READ = 'properties:read',
  PROPERTIES_WRITE = 'properties:write',
  ROOM_TYPES_READ = 'room_types:read',
  ROOM_TYPES_WRITE = 'room_types:write',
  INVENTORY_READ = 'inventory:read',
  INVENTORY_WRITE = 'inventory:write',
  RATES_READ = 'rates:read',
  RATES_WRITE = 'rates:write',
  RESERVATIONS_READ = 'reservations:read',
  RESERVATIONS_WRITE = 'reservations:write',
  SUBSCRIPTION_READ = 'subscription:read',
  SUBSCRIPTION_WRITE = 'subscription:write',
  AUDIT_READ = 'audit:read',
  OTA_ACCOUNTS_READ = 'ota_accounts:read',
  OTA_ACCOUNTS_WRITE = 'ota_accounts:write',
  OTA_MAPPINGS_READ = 'ota_mappings:read',
  OTA_MAPPINGS_WRITE = 'ota_mappings:write',
}

export enum TenantStatus {
  TRIAL = 'TRIAL',
  ACTIVE = 'ACTIVE',
  SUSPENDED = 'SUSPENDED',
}

export enum PropertyType {
  HOTEL = 'HOTEL',
  RESORT = 'RESORT',
  LODGE = 'LODGE',
  GUEST_HOUSE = 'GUEST_HOUSE',
  SERVICED_APARTMENT = 'SERVICED_APARTMENT',
}

export enum OtaChannel {
  BOOKING_COM = 'BOOKING_COM',
  MAKEMYTRIP = 'MAKEMYTRIP',
  GOIBIBO = 'GOIBIBO',
  AGODA = 'AGODA',
  EXPEDIA = 'EXPEDIA',
  AIRBNB = 'AIRBNB',
}

export enum SubscriptionTier {
  STARTER = 'STARTER',
  GROWTH = 'GROWTH',
  ENTERPRISE = 'ENTERPRISE',
}

export enum SubscriptionStatus {
  TRIAL = 'TRIAL',
  ACTIVE = 'ACTIVE',
  PAST_DUE = 'PAST_DUE',
  CANCELLED = 'CANCELLED',
  EXPIRED = 'EXPIRED',
}

export enum BillingInterval {
  MONTHLY = 'MONTHLY',
  YEARLY = 'YEARLY',
}

export enum MealPlan {
  ROOM_ONLY = 'ROOM_ONLY',
  BREAKFAST_INCLUDED = 'BREAKFAST_INCLUDED',
  HALF_BOARD = 'HALF_BOARD',
  FULL_BOARD = 'FULL_BOARD',
  ALL_INCLUSIVE = 'ALL_INCLUSIVE',
}

export enum ReservationSource {
  DIRECT = 'DIRECT',
  BOOKING_COM = 'BOOKING_COM',
  MAKEMYTRIP = 'MAKEMYTRIP',
  GOIBIBO = 'GOIBIBO',
  AGODA = 'AGODA',
  EXPEDIA = 'EXPEDIA',
  AIRBNB = 'AIRBNB',
  OTHER = 'OTHER',
}

export enum ReservationStatus {
  CONFIRMED = 'CONFIRMED',
  MODIFIED = 'MODIFIED',
  CANCELLED = 'CANCELLED',
  UNMAPPED_ATTENTION_REQUIRED = 'UNMAPPED_ATTENTION_REQUIRED',
}

export enum ReservationEventType {
  NEW = 'NEW',
  MODIFY = 'MODIFY',
  CANCEL = 'CANCEL',
}

export enum ReservationEventStatus {
  PROCESSED = 'PROCESSED',
  DUPLICATE = 'DUPLICATE',
  FAILED = 'FAILED',
}

export enum PricingRecommendationStatus {
  PENDING = 'PENDING',
  APPROVED = 'APPROVED',
  EDITED_AND_APPROVED = 'EDITED_AND_APPROVED',
  REJECTED = 'REJECTED',
  EXPIRED = 'EXPIRED',
}

