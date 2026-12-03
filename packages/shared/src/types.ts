import {
  BillingInterval,
  MealPlan,
  PropertyType,
  ReservationEventStatus,
  ReservationEventType,
  ReservationSource,
  ReservationStatus,
  SubscriptionStatus,
  SubscriptionTier,
  TenantStatus,
  UserRole,
} from './enums';

export interface HealthDependencyStatus {
  status: 'up' | 'down' | 'not_configured';
  latencyMs?: number;
  message?: string;
}

export interface HealthStatusResponse {
  status: 'ok' | 'degraded';
  service: string;
  version: string;
  timestamp: string;
  uptimeSeconds: number;
  dependencies: {
    database: HealthDependencyStatus;
    redis: HealthDependencyStatus;
  };
}

export interface ApiErrorResponse {
  statusCode: number;
  error: string;
  message: string | string[];
  timestamp: string;
  path: string;
  correlationId?: string;
}

export interface PaginatedResponse<T> {
  items: T[];
  total: number;
  page: number;
  limit: number;
}

export interface TenantSummary {
  id: string;
  name: string;
  slug: string;
  status: TenantStatus;
  tier: SubscriptionTier;
}

export interface UserSummary {
  id: string;
  tenantId: string | null;
  email: string;
  fullName: string;
  role: UserRole;
  isActive: boolean;
}

export interface PropertySummary {
  id: string;
  tenantId: string;
  name: string;
  propertyType: PropertyType;
  timezone: string;
  currency: string;
  countryCode: string;
  city: string;
  address: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
  isActive: boolean;
}

export interface RoomTypeSummary {
  id: string;
  tenantId: string;
  propertyId: string;
  code: string;
  name: string;
  description: string | null;
  totalPhysicalRooms: number;
  baseOccupancy: number;
  maxOccupancy: number;
  maxAdults: number;
  maxChildren: number;
  defaultBaseRate: string | number;
  isActive: boolean;
}

export interface SubscriptionPlanSummary {
  id: string;
  code: SubscriptionTier;
  name: string;
  maxProperties: number;
  maxRoomTypes: number;
  monthlyPriceCents: number;
  yearlyPriceCents: number;
  currency: string;
  featuresJson: Record<string, unknown> | null;
}

export interface TenantSubscriptionSummary {
  id: string;
  tenantId: string;
  status: SubscriptionStatus;
  billingInterval: BillingInterval;
  provider: string | null;
  trialEndsAt: string | null;
  currentPeriodStart: string;
  currentPeriodEnd: string;
  plan: SubscriptionPlanSummary;
  usage: {
    propertiesCount: number;
    roomTypesCount: number;
  };
}

export interface InventoryDayItem {
  id: string | null;
  tenantId: string;
  propertyId: string;
  roomTypeId: string;
  inventoryDate: string;
  totalRooms: number;
  blockedRooms: number;
  reservedRooms: number;
  availableRooms: number;
  stopSell: boolean;
  minimumStay: number;
  maximumStay: number | null;
  isDefaulted: boolean;
}

export interface RatePlanSummary {
  id: string;
  tenantId: string;
  propertyId: string;
  roomTypeId: string | null;
  code: string;
  name: string;
  description: string | null;
  mealPlan: MealPlan;
  isRefundable: boolean;
  isActive: boolean;
}

export interface RateDayItem {
  id: string | null;
  tenantId: string;
  propertyId: string;
  roomTypeId: string;
  ratePlanId: string;
  rateDate: string;
  baseRate: number;
  currency: string;
  minRate: number | null;
  maxRate: number | null;
  isActive: boolean;
  version: number;
  isDefaulted: boolean;
}

export interface RateHistoryItem {
  id: string;
  tenantId: string;
  propertyId: string;
  roomTypeId: string;
  ratePlanId: string;
  actorUserId: string | null;
  rateDate: string;
  previousRate: number | null;
  newRate: number;
  currency: string;
  reason: string | null;
  createdAt: string;
}

export interface NightlyRateSnapshot {
  date: string;
  baseRate: number;
  currency: string;
}

export interface ReservationRoomSummary {
  id: string;
  tenantId: string;
  reservationId: string;
  roomTypeId: string;
  ratePlanId: string | null;
  quantity: number;
  adults: number;
  children: number;
  nightlyRates: NightlyRateSnapshot[];
  subtotalAmount: number;
}

export interface ReservationEventSummary {
  id: string;
  tenantId: string;
  reservationId: string | null;
  source: ReservationSource;
  externalEventId: string;
  eventType: ReservationEventType;
  status: ReservationEventStatus;
  processedAt: string | null;
  createdAt: string;
}

export interface ReservationSummary {
  id: string;
  reservationCode: string;
  tenantId: string;
  propertyId: string;
  source: ReservationSource;
  externalReservationId: string | null;
  status: ReservationStatus;
  checkInDate: string;
  checkOutDate: string;
  nights: number;
  currency: string;
  totalAmount: number;
  guestName: string;
  bookedAt: string;
  cancelledAt: string | null;
  version: number;
}

export interface ReservationDetail extends ReservationSummary {
  guestEmail: string | null;
  guestPhone: string | null;
  specialRequests: string | null;
  cancellationReason: string | null;
  rooms: ReservationRoomSummary[];
  events: ReservationEventSummary[];
}

export interface AuthSessionUser {
  id: string;
  tenantId: string | null;
  email: string;
  fullName: string;
  role: UserRole;
  propertyIds: string[];
}

export interface AuthResponse {
  accessToken: string;
  expiresInSeconds: number;
  user: AuthSessionUser;
}

