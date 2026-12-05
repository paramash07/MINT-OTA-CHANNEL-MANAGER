// Shared sync-readiness rule for rate-plan mappings.
//
// Extracted unchanged from OtaRatePlanMappingsService (Phase 8C.3) so that the
// mapping API and the Phase 8E mapping resolver use exactly one rule. The order of
// blockers is part of the API response and must not change.

export type SyncReadinessBlocker =
  | 'MAPPING_INACTIVE'
  | 'MAPPING_INVALID'
  | 'ACCOUNT_NOT_CONNECTED'
  | 'PROPERTY_MAPPING_INACTIVE'
  | 'ROOM_MAPPING_INACTIVE'
  | 'ROOM_TYPE_INACTIVE'
  | 'RATE_PLAN_INACTIVE';

export interface SyncReadinessInput {
  /** Rate-plan mapping status. */
  mappingStatus: string;
  accountStatus: string;
  /** Status of the account's property mapping for the property, or undefined if none. */
  propertyMappingStatus: string | null | undefined;
  roomMappingStatus: string;
  roomTypeActive: boolean;
  ratePlanActive: boolean;
}

export interface SyncReadiness {
  ready: boolean;
  blockers: SyncReadinessBlocker[];
}

export function computeSyncReadiness(input: SyncReadinessInput): SyncReadiness {
  const blockers: SyncReadinessBlocker[] = [];
  if (input.mappingStatus === 'INACTIVE') blockers.push('MAPPING_INACTIVE');
  if (input.mappingStatus === 'INVALID') blockers.push('MAPPING_INVALID');
  if (input.accountStatus !== 'CONNECTED') blockers.push('ACCOUNT_NOT_CONNECTED');
  if (input.propertyMappingStatus !== 'ACTIVE') blockers.push('PROPERTY_MAPPING_INACTIVE');
  if (input.roomMappingStatus !== 'ACTIVE') blockers.push('ROOM_MAPPING_INACTIVE');
  if (!input.roomTypeActive) blockers.push('ROOM_TYPE_INACTIVE');
  if (!input.ratePlanActive) blockers.push('RATE_PLAN_INACTIVE');
  return { ready: blockers.length === 0, blockers };
}
