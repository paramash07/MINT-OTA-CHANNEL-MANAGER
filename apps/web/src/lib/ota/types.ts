// Response shapes of the OTA endpoints under /properties/:propertyId/ota.
// They mirror the backend `toSafe*` mappers in apps/api/src/ota. None of these
// types carries credential values or encrypted credential fields: the backend
// never returns them, and the frontend must never model them.

import { OtaChannel } from '@mint/shared';

export type OtaAccountStatus = 'DISCONNECTED' | 'CONNECTING' | 'CONNECTED' | 'ERROR' | 'DISABLED';

export type OtaMappingStatus = 'ACTIVE' | 'INACTIVE' | 'INVALID';

export type SyncReadinessBlocker =
  | 'MAPPING_INACTIVE'
  | 'MAPPING_INVALID'
  | 'ACCOUNT_NOT_CONNECTED'
  | 'PROPERTY_MAPPING_INACTIVE'
  | 'ROOM_MAPPING_INACTIVE'
  | 'ROOM_TYPE_INACTIVE'
  | 'RATE_PLAN_INACTIVE';

export interface OtaProviderRef {
  id: string;
  code: OtaChannel | string;
  name: string;
}

export interface OtaProvider extends OtaProviderRef {
  description: string | null;
  capabilities: unknown;
}

export interface OtaAccountPropertyMappingSummary {
  externalPropertyId: string;
  externalPropertyName: string | null;
  status: OtaMappingStatus;
}

export interface OtaAccount {
  id: string;
  tenantId: string;
  propertyId: string;
  provider: OtaProviderRef;
  status: OtaAccountStatus;
  credentialsConfigured: boolean;
  credentialsUpdatedAt: string | null;
  credentialsRevokedAt: string | null;
  lastHealthCheckAt: string | null;
  lastSuccessfulSyncAt: string | null;
  lastErrorCode: string | null;
  propertyMappings: OtaAccountPropertyMappingSummary[];
  createdAt: string;
  updatedAt: string;
}

interface OtaMappingBase {
  id: string;
  tenantId: string;
  propertyId: string;
  accountId: string;
  accountStatus: OtaAccountStatus;
  provider: OtaProviderRef;
  status: OtaMappingStatus;
  createdAt: string;
  updatedAt: string;
}

export interface OtaPropertyMapping extends OtaMappingBase {
  externalPropertyId: string;
  externalPropertyName: string | null;
}

export interface OtaRoomTypeRef {
  id: string;
  code: string;
  name: string;
  isActive: boolean;
}

export interface OtaRoomMapping extends OtaMappingBase {
  roomType: OtaRoomTypeRef;
  externalRoomId: string;
  externalRoomName: string | null;
}

export interface OtaRatePlanRef {
  id: string;
  code: string;
  name: string;
  roomTypeId: string | null;
  mealPlan: string;
  isRefundable: boolean;
  isActive: boolean;
}

export interface SyncReadiness {
  ready: boolean;
  blockers: SyncReadinessBlocker[];
}

export interface OtaRatePlanMapping extends OtaMappingBase {
  roomType: OtaRoomTypeRef;
  ratePlan: OtaRatePlanRef;
  roomMapping: {
    id: string;
    externalRoomId: string;
    externalRoomName: string | null;
    status: OtaMappingStatus;
  };
  externalRatePlanId: string;
  externalRatePlanName: string | null;
  syncReadiness: SyncReadiness;
}

/** Write-only credential payload. Values are sent once and never read back. */
export type OtaCredentialsPayload = Record<string, string>;

export interface CreateOtaAccountPayload {
  providerCode: string;
  externalPropertyId?: string;
  externalPropertyName?: string;
  credentials?: OtaCredentialsPayload;
}
