import * as apiClient from '@/lib/api-client';
import { ApiError } from '@/lib/api-client';
import { otaApi } from './ota-api';
import {
  accountStatusLabel,
  blockerLabel,
  connectionHealthText,
  CONNECTION_NOT_VERIFIED,
  credentialRowsToPayload,
  describeApiError,
  hasControlCharacters,
  SYNC_NOT_STARTED,
  syncStatusText,
  validateCredentialRows,
  validateExternalId,
  validateExternalName,
} from './ota-ui';

describe('OTA UI helpers', () => {
  it('never labels an account as connected, verified or synchronized', () => {
    expect(accountStatusLabel('CONNECTED')).toBe('Account enabled');
    expect(accountStatusLabel('DISABLED')).toBe('Account disabled');
    expect(accountStatusLabel('DISCONNECTED')).toBe('Disconnected');
    for (const status of ['CONNECTED', 'DISABLED', 'DISCONNECTED', 'CONNECTING', 'ERROR']) {
      expect(accountStatusLabel(status)).not.toMatch(/^connected$|verified|sync|active$/i);
    }
    expect(blockerLabel('ACCOUNT_NOT_CONNECTED')).toBe('OTA account is not enabled');
  });

  it('shows health and sync timestamps only when the backend recorded them', () => {
    expect(connectionHealthText({ lastHealthCheckAt: null })).toBe(CONNECTION_NOT_VERIFIED);
    expect(syncStatusText({ lastSuccessfulSyncAt: null })).toBe(SYNC_NOT_STARTED);
    expect(connectionHealthText({ lastHealthCheckAt: '2026-12-01T10:00:00.000Z' })).toMatch(
      /^Last health check recorded: /,
    );
  });

  it('validates external identifiers like the backend DTOs', () => {
    expect(validateExternalId('External room ID', '   ')).toMatch(/required/);
    expect(validateExternalId('External room ID', 'x'.repeat(151))).toMatch(/at most 150/);
    expect(validateExternalId('External room ID', 'abc\tdef')).toMatch(/control characters/);
    expect(validateExternalId('External room ID', 'Deluxe – 101')).toBeNull();
    expect(validateExternalName('Name', '')).toBeNull();
    expect(validateExternalName('Name', 'x'.repeat(256))).toMatch(/at most 255/);
    expect(validateExternalName('Name', 'a\u0000b')).toMatch(/control characters/);
    expect(hasControlCharacters('\u0085')).toBe(true);
    expect(hasControlCharacters('Café ☕')).toBe(false);
  });

  it('applies only generic credential-row checks', () => {
    expect(validateCredentialRows([])).toMatch(/at least one/);
    expect(validateCredentialRows([{ id: 1, key: ' ', value: 'v' }])).toMatch(/needs a name/);
    expect(
      validateCredentialRows([
        { id: 1, key: 'k', value: 'a' },
        { id: 2, key: ' k ', value: 'b' },
      ]),
    ).toMatch(/more than once/);
    expect(validateCredentialRows([{ id: 1, key: 'k', value: '' }])).toMatch(/Enter a value/);
    const rows = [
      { id: 1, key: ' clientId ', value: 'id-1' },
      { id: 2, key: 'secret', value: ' s p ' },
    ];
    expect(validateCredentialRows(rows)).toBeNull();
    expect(credentialRowsToPayload(rows)).toEqual({ clientId: 'id-1', secret: ' s p ' });
  });

  it('describes 401, 403, 404, 409 and validation errors', () => {
    expect(describeApiError(new ApiError(401, 'Invalid or expired access token'), 'x')).toMatchObject({
      kind: 'unauthenticated',
      message: expect.stringMatching(/session has expired/),
    });
    expect(describeApiError(new ApiError(403, 'Insufficient permissions for this action'), 'x'))
      .toMatchObject({ kind: 'forbidden', message: expect.stringMatching(/permission/) });
    expect(describeApiError(new ApiError(404, 'OTA channel account not found'), 'x')).toMatchObject({
      kind: 'not_found',
    });
    const conflict = describeApiError(
      new ApiError(409, 'An OTA account already exists for this provider and property'),
      'x',
    );
    expect(conflict.kind).toBe('conflict');
    expect(conflict.message).toMatch(/already exists.*values you entered are kept/);
    expect(
      describeApiError(new ApiError(400, 'externalRoomId must be non-empty'), 'x'),
    ).toMatchObject({ kind: 'validation', message: 'externalRoomId must be non-empty' });
    expect(describeApiError(new Error('Network down'), 'fallback').message).toBe('Network down');
    expect(describeApiError('weird', 'fallback').message).toBe('fallback');
  });
});

describe('otaApi request shapes', () => {
  let spy: jest.SpyInstance;
  beforeEach(() => {
    spy = jest.spyOn(apiClient, 'apiFetch').mockResolvedValue({});
  });
  afterEach(() => spy.mockRestore());

  it('uses the implemented /ota routes with the documented bodies', async () => {
    await otaApi.listProviders('p1');
    await otaApi.createAccount('p1', { providerCode: 'AGODA' });
    await otaApi.replaceCredentials('p1', 'a1', { k: 'v' });
    await otaApi.rotateCredentials('p1', 'a1');
    await otaApi.enableAccount('p1', 'a1');
    await otaApi.disableAccount('p1', 'a1');
    await otaApi.disconnectAccount('p1', 'a1');
    await otaApi.upsertPropertyMapping('p1', 'a1', { externalPropertyId: 'X', externalPropertyName: '' });
    await otaApi.setPropertyMappingActive('p1', 'a1', false);
    await otaApi.upsertRoomMapping('p1', 'a1', 'rt1', { externalRoomId: 'R', externalRoomName: 'n' });
    await otaApi.setRoomMappingActive('p1', 'a1', 'rt1', true);
    await otaApi.upsertRatePlanMapping('p1', 'a1', 'rt1', 'rp1', {
      externalRatePlanId: 'RP',
      externalRatePlanName: '',
    });
    await otaApi.setRatePlanMappingActive('p1', 'a1', 'rt1', 'rp1', false);

    const calls = spy.mock.calls.map(([path, init]) => [path, init?.method ?? 'GET', init?.body]);
    expect(calls).toEqual([
      ['/properties/p1/ota/providers', 'GET', undefined],
      ['/properties/p1/ota/accounts', 'POST', JSON.stringify({ providerCode: 'AGODA' })],
      ['/properties/p1/ota/accounts/a1/credentials', 'PUT', JSON.stringify({ credentials: { k: 'v' } })],
      ['/properties/p1/ota/accounts/a1/credentials/rotate', 'POST', undefined],
      ['/properties/p1/ota/accounts/a1/activate', 'POST', undefined],
      ['/properties/p1/ota/accounts/a1/deactivate', 'POST', undefined],
      ['/properties/p1/ota/accounts/a1/disconnect', 'POST', undefined],
      [
        '/properties/p1/ota/accounts/a1/property-mapping',
        'PUT',
        JSON.stringify({ externalPropertyId: 'X', externalPropertyName: '' }),
      ],
      ['/properties/p1/ota/accounts/a1/property-mapping/deactivate', 'POST', undefined],
      [
        '/properties/p1/ota/accounts/a1/room-mappings/rt1',
        'PUT',
        JSON.stringify({ externalRoomId: 'R', externalRoomName: 'n' }),
      ],
      ['/properties/p1/ota/accounts/a1/room-mappings/rt1/activate', 'POST', undefined],
      [
        '/properties/p1/ota/accounts/a1/room-mappings/rt1/rate-plan-mappings/rp1',
        'PUT',
        JSON.stringify({ externalRatePlanId: 'RP', externalRatePlanName: '' }),
      ],
      [
        '/properties/p1/ota/accounts/a1/room-mappings/rt1/rate-plan-mappings/rp1/deactivate',
        'POST',
        undefined,
      ],
    ]);
  });

  it('encodes path segments', async () => {
    await otaApi.listAccounts('a/b');
    expect(spy).toHaveBeenCalledWith('/properties/a%2Fb/ota/accounts');
  });
});
