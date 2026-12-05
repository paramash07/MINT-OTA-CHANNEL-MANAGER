// Typed wrappers for the existing OTA account and mapping endpoints.
// All calls go through apiFetch, so authentication, refresh and error handling
// follow the application-wide conventions. The backend authorizes every call.

import { apiFetch } from '@/lib/api-client';
import {
  CreateOtaAccountPayload,
  OtaAccount,
  OtaCredentialsPayload,
  OtaPropertyMapping,
  OtaProvider,
  OtaRatePlanMapping,
  OtaRoomMapping,
} from './types';

const seg = (value: string) => encodeURIComponent(value);

function otaBase(propertyId: string): string {
  return `/properties/${seg(propertyId)}/ota`;
}

function accountPath(propertyId: string, accountId: string): string {
  return `${otaBase(propertyId)}/accounts/${seg(accountId)}`;
}

function roomMappingPath(propertyId: string, accountId: string, roomTypeId: string): string {
  return `${accountPath(propertyId, accountId)}/room-mappings/${seg(roomTypeId)}`;
}

function ratePlanMappingPath(
  propertyId: string,
  accountId: string,
  roomTypeId: string,
  ratePlanId: string,
): string {
  return `${roomMappingPath(propertyId, accountId, roomTypeId)}/rate-plan-mappings/${seg(ratePlanId)}`;
}

const post = { method: 'POST' } as const;

export const otaApi = {
  listProviders(propertyId: string) {
    return apiFetch<OtaProvider[]>(`${otaBase(propertyId)}/providers`);
  },

  listAccounts(propertyId: string) {
    return apiFetch<OtaAccount[]>(`${otaBase(propertyId)}/accounts`);
  },

  createAccount(propertyId: string, payload: CreateOtaAccountPayload) {
    return apiFetch<OtaAccount>(`${otaBase(propertyId)}/accounts`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  replaceCredentials(propertyId: string, accountId: string, credentials: OtaCredentialsPayload) {
    return apiFetch<OtaAccount>(`${accountPath(propertyId, accountId)}/credentials`, {
      method: 'PUT',
      body: JSON.stringify({ credentials }),
    });
  },

  rotateCredentials(propertyId: string, accountId: string) {
    return apiFetch<OtaAccount>(`${accountPath(propertyId, accountId)}/credentials/rotate`, post);
  },

  enableAccount(propertyId: string, accountId: string) {
    return apiFetch<OtaAccount>(`${accountPath(propertyId, accountId)}/activate`, post);
  },

  disableAccount(propertyId: string, accountId: string) {
    return apiFetch<OtaAccount>(`${accountPath(propertyId, accountId)}/deactivate`, post);
  },

  disconnectAccount(propertyId: string, accountId: string) {
    return apiFetch<OtaAccount>(`${accountPath(propertyId, accountId)}/disconnect`, post);
  },

  getPropertyMapping(propertyId: string, accountId: string) {
    return apiFetch<OtaPropertyMapping>(`${accountPath(propertyId, accountId)}/property-mapping`);
  },

  upsertPropertyMapping(
    propertyId: string,
    accountId: string,
    body: { externalPropertyId: string; externalPropertyName: string },
  ) {
    return apiFetch<OtaPropertyMapping>(`${accountPath(propertyId, accountId)}/property-mapping`, {
      method: 'PUT',
      body: JSON.stringify(body),
    });
  },

  setPropertyMappingActive(propertyId: string, accountId: string, active: boolean) {
    return apiFetch<OtaPropertyMapping>(
      `${accountPath(propertyId, accountId)}/property-mapping/${active ? 'activate' : 'deactivate'}`,
      post,
    );
  },

  listRoomMappings(propertyId: string, accountId: string) {
    return apiFetch<OtaRoomMapping[]>(`${accountPath(propertyId, accountId)}/room-mappings`);
  },

  upsertRoomMapping(
    propertyId: string,
    accountId: string,
    roomTypeId: string,
    body: { externalRoomId: string; externalRoomName: string },
  ) {
    return apiFetch<OtaRoomMapping>(roomMappingPath(propertyId, accountId, roomTypeId), {
      method: 'PUT',
      body: JSON.stringify(body),
    });
  },

  setRoomMappingActive(propertyId: string, accountId: string, roomTypeId: string, active: boolean) {
    return apiFetch<OtaRoomMapping>(
      `${roomMappingPath(propertyId, accountId, roomTypeId)}/${active ? 'activate' : 'deactivate'}`,
      post,
    );
  },

  listRatePlanMappings(propertyId: string, accountId: string) {
    return apiFetch<OtaRatePlanMapping[]>(
      `${accountPath(propertyId, accountId)}/rate-plan-mappings`,
    );
  },

  upsertRatePlanMapping(
    propertyId: string,
    accountId: string,
    roomTypeId: string,
    ratePlanId: string,
    body: { externalRatePlanId: string; externalRatePlanName: string },
  ) {
    return apiFetch<OtaRatePlanMapping>(
      ratePlanMappingPath(propertyId, accountId, roomTypeId, ratePlanId),
      { method: 'PUT', body: JSON.stringify(body) },
    );
  },

  setRatePlanMappingActive(
    propertyId: string,
    accountId: string,
    roomTypeId: string,
    ratePlanId: string,
    active: boolean,
  ) {
    return apiFetch<OtaRatePlanMapping>(
      `${ratePlanMappingPath(propertyId, accountId, roomTypeId, ratePlanId)}/${
        active ? 'activate' : 'deactivate'
      }`,
      post,
    );
  },
};
