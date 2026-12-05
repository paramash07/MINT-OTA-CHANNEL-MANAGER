// Display labels, input validation and error interpretation for the OTA UI.
//
// Wording rule: an account in backend status CONNECTED has only been *enabled*
// (credentials are stored). No connection test or synchronization has run, so
// the UI must never describe it as connected, verified or synchronized.

import { ApiError } from '@/lib/api-client';
import { OtaAccount, OtaAccountStatus, OtaMappingStatus, SyncReadinessBlocker } from './types';

export const ACCOUNT_STATUS_LABELS: Record<OtaAccountStatus, string> = {
  CONNECTED: 'Account enabled',
  DISABLED: 'Account disabled',
  DISCONNECTED: 'Disconnected',
  CONNECTING: 'Pending',
  ERROR: 'Error',
};

export function accountStatusLabel(status: string): string {
  return ACCOUNT_STATUS_LABELS[status as OtaAccountStatus] ?? status;
}

export const MAPPING_STATUS_LABELS: Record<OtaMappingStatus, string> = {
  ACTIVE: 'Active',
  INACTIVE: 'Inactive',
  INVALID: 'Invalid',
};

export function mappingStatusLabel(status: string): string {
  return MAPPING_STATUS_LABELS[status as OtaMappingStatus] ?? status;
}

export const BLOCKER_LABELS: Record<SyncReadinessBlocker, string> = {
  MAPPING_INACTIVE: 'Rate-plan mapping is inactive',
  MAPPING_INVALID: 'Rate-plan mapping is invalid',
  ACCOUNT_NOT_CONNECTED: 'OTA account is not enabled',
  PROPERTY_MAPPING_INACTIVE: 'Property mapping is not active',
  ROOM_MAPPING_INACTIVE: 'Room mapping is not active',
  ROOM_TYPE_INACTIVE: 'Room type is inactive',
  RATE_PLAN_INACTIVE: 'Rate plan is inactive',
};

export function blockerLabel(blocker: string): string {
  return BLOCKER_LABELS[blocker as SyncReadinessBlocker] ?? blocker;
}

export const CONNECTION_NOT_VERIFIED = 'Connection not verified';
export const SYNC_NOT_STARTED = 'Synchronization not started';

export const ENABLE_EXPLANATION =
  'Enabling an account only confirms that credentials are stored. MINT does not test the connection with the OTA provider in this release.';

export const ROTATE_EXPLANATION =
  'Rotation re-encrypts the stored credentials with the current encryption key. It does not contact the OTA provider and does not test, renew or change the credentials.';

export const DISCONNECT_EXPLANATION =
  'Disconnecting permanently deletes the stored credentials and disables the account. Mappings are kept. New credentials must be entered to enable the account again.';

export const CREDENTIAL_REQUIREMENTS_NOTE =
  "Credential requirements depend on each provider's authorized integration specification. Enter the keys and values exactly as issued by the OTA provider or your authorized connectivity partner.";

export function formatTimestamp(value: string | null): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString();
}

/** Health line text. Only a real backend timestamp is ever shown. */
export function connectionHealthText(account: Pick<OtaAccount, 'lastHealthCheckAt'>): string {
  const ts = formatTimestamp(account.lastHealthCheckAt);
  return ts ? `Last health check recorded: ${ts}` : CONNECTION_NOT_VERIFIED;
}

/** Sync line text. Only a real backend timestamp is ever shown. */
export function syncStatusText(account: Pick<OtaAccount, 'lastSuccessfulSyncAt'>): string {
  const ts = formatTimestamp(account.lastSuccessfulSyncAt);
  return ts ? `Last successful sync recorded: ${ts}` : SYNC_NOT_STARTED;
}

// ---------------------------------------------------------------------------
// Validation (mirrors the backend DTO rules; the backend remains authoritative)
// ---------------------------------------------------------------------------

export const EXTERNAL_ID_MAX = 150;
export const EXTERNAL_NAME_MAX = 255;

/** Unicode Cc category: U+0000–U+001F and U+007F–U+009F. */
export function hasControlCharacters(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}

export function validateExternalId(label: string, value: string): string | null {
  if (value.trim().length === 0) return `${label} is required.`;
  if (value.length > EXTERNAL_ID_MAX) return `${label} must be at most ${EXTERNAL_ID_MAX} characters.`;
  if (hasControlCharacters(value)) return `${label} must not contain control characters.`;
  return null;
}

export function validateExternalName(label: string, value: string): string | null {
  if (value.length > EXTERNAL_NAME_MAX) {
    return `${label} must be at most ${EXTERNAL_NAME_MAX} characters.`;
  }
  if (hasControlCharacters(value)) return `${label} must not contain control characters.`;
  return null;
}

export interface CredentialRow {
  id: number;
  key: string;
  value: string;
}

/**
 * Generic checks only: provider-specific credential names and rules are not
 * known to MINT and must not be invented here.
 */
export function validateCredentialRows(rows: CredentialRow[]): string | null {
  if (rows.length === 0) return 'Add at least one credential field.';
  const seen = new Set<string>();
  for (const row of rows) {
    const key = row.key.trim();
    if (!key) return 'Every credential field needs a name.';
    if (hasControlCharacters(key)) return 'Credential field names must not contain control characters.';
    if (seen.has(key)) return `Credential field "${key}" is listed more than once.`;
    seen.add(key);
    if (row.value.length === 0) return `Enter a value for "${key}".`;
  }
  return null;
}

export function credentialRowsToPayload(rows: CredentialRow[]): Record<string, string> {
  const payload: Record<string, string> = {};
  for (const row of rows) {
    payload[row.key.trim()] = row.value;
  }
  return payload;
}

// ---------------------------------------------------------------------------
// Error interpretation
// ---------------------------------------------------------------------------

export type ApiErrorKind =
  | 'unauthenticated'
  | 'forbidden'
  | 'not_found'
  | 'conflict'
  | 'validation'
  | 'other';

export interface DescribedError {
  kind: ApiErrorKind;
  status: number | null;
  message: string;
}

export function describeApiError(err: unknown, fallback: string): DescribedError {
  if (err instanceof ApiError) {
    const serverMessage = err.message || fallback;
    switch (err.status) {
      case 401:
        return {
          kind: 'unauthenticated',
          status: 401,
          message: 'Your session has expired. Sign in again to continue.',
        };
      case 403:
        return {
          kind: 'forbidden',
          status: 403,
          message: `You don't have permission for this action on this property. (${serverMessage})`,
        };
      case 404:
        return {
          kind: 'not_found',
          status: 404,
          message: `This record no longer exists or is not available for this property. (${serverMessage})`,
        };
      case 409:
        return {
          kind: 'conflict',
          status: 409,
          message: `${serverMessage} Reload the current data and try again; any values you entered are kept.`,
        };
      case 400:
      case 422:
        return { kind: 'validation', status: err.status, message: serverMessage };
      default:
        return { kind: 'other', status: err.status, message: serverMessage };
    }
  }
  return {
    kind: 'other',
    status: null,
    message: err instanceof Error && err.message ? err.message : fallback,
  };
}

export function isNotFound(err: unknown): boolean {
  return err instanceof ApiError && err.status === 404;
}
