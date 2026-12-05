import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as apiClient from '@/lib/api-client';
import { ApiError } from '@/lib/api-client';
import { OtaAccount } from '@/lib/ota/types';
import { AccountPanel } from './account-panel';
import { CredentialEditor } from './credential-fields';
import { MappingsPanel } from './mappings-panel';

const SECRET = 'S3cr3t-Value-Do-Not-Leak';

function account(overrides: Partial<OtaAccount> = {}): OtaAccount {
  return {
    id: 'acc-1',
    tenantId: 't1',
    propertyId: 'prop-1',
    provider: { id: 'pv-2', code: 'BOOKING_COM', name: 'Booking.com' },
    status: 'CONNECTED',
    credentialsConfigured: true,
    credentialsUpdatedAt: '2026-12-04T10:00:00.000Z',
    credentialsRevokedAt: null,
    lastHealthCheckAt: null,
    lastSuccessfulSyncAt: null,
    lastErrorCode: null,
    propertyMappings: [],
    createdAt: '2026-12-04T09:00:00.000Z',
    updatedAt: '2026-12-04T10:00:00.000Z',
    ...overrides,
  };
}

describe('Phase 8D credential handling', () => {
  let apiFetchSpy: jest.SpyInstance;
  let setItemSpy: jest.SpyInstance;
  let consoleSpies: jest.SpyInstance[];

  beforeEach(() => {
    apiFetchSpy = jest.spyOn(apiClient, 'apiFetch');
    setItemSpy = jest.spyOn(Storage.prototype, 'setItem');
    consoleSpies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) =>
      jest.spyOn(console, m).mockImplementation(() => undefined),
    );
  });

  afterEach(() => {
    // The secret must never reach storage or the console.
    expect(setItemSpy).not.toHaveBeenCalled();
    for (const spy of consoleSpies) {
      expect(JSON.stringify(spy.mock.calls)).not.toContain(SECRET);
      spy.mockRestore();
    }
    setItemSpy.mockRestore();
    apiFetchSpy.mockRestore();
  });

  function renderPanel(onAccountChanged = jest.fn()) {
    render(
      <AccountPanel
        propertyId="prop-1"
        account={account()}
        canWriteAccounts
        onAccountChanged={onAccountChanged}
        onReload={jest.fn()}
      />,
    );
    return onAccountChanged;
  }

  function fillRow(index: number, key: string, value: string) {
    fireEvent.change(screen.getByLabelText(`Field name ${index}`), { target: { value: key } });
    fireEvent.change(screen.getByLabelText(`Value ${index}`), { target: { value } });
  }

  it('uses write-only password inputs, never pre-fills, and clears values after saving', async () => {
    apiFetchSpy.mockResolvedValue(account({ credentialsUpdatedAt: '2026-12-04T12:00:00.000Z' }));
    const onAccountChanged = renderPanel();

    fireEvent.click(screen.getByRole('button', { name: 'Replace credentials' }));
    const valueInput = screen.getByLabelText('Value 1') as HTMLInputElement;
    expect(valueInput.type).toBe('password');
    expect(valueInput.value).toBe('');
    expect(valueInput.getAttribute('autocomplete')).toBe('new-password');
    expect(screen.getByText(/depend on each provider's authorized integration specification/)).toBeTruthy();

    fillRow(1, 'clientId', 'client-123');
    fireEvent.click(screen.getByRole('button', { name: 'Add field' }));
    fillRow(2, 'clientSecret', SECRET);
    fireEvent.click(screen.getByRole('button', { name: 'Save credentials' }));

    await screen.findByText(/Credentials saved \(encrypted\)/);
    expect(apiFetchSpy).toHaveBeenCalledWith('/properties/prop-1/ota/accounts/acc-1/credentials', {
      method: 'PUT',
      body: JSON.stringify({ credentials: { clientId: 'client-123', clientSecret: SECRET } }),
    });
    expect(onAccountChanged).toHaveBeenCalledTimes(1);
    expect(screen.queryByDisplayValue(SECRET)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Replace credentials' }));
    expect((screen.getByLabelText('Value 1') as HTMLInputElement).value).toBe('');
    expect(screen.queryByLabelText('Value 2')).toBeNull();
  });

  it('clears values on cancel and on unmount', () => {
    const { unmount } = render(
      <CredentialEditor title="Enter credentials" submitLabel="Save" idPrefix="t" onSubmit={jest.fn()} onCancel={jest.fn()} />,
    );
    fillRow(1, 'token', SECRET);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByDisplayValue(SECRET)).toBeNull();

    fillRow(1, 'token', SECRET);
    unmount();
    render(
      <CredentialEditor title="Enter credentials" submitLabel="Save" idPrefix="t" onSubmit={jest.fn()} onCancel={jest.fn()} />,
    );
    expect(screen.queryByDisplayValue(SECRET)).toBeNull();
  });

  it('validates rows locally and keeps input after a backend validation error', async () => {
    apiFetchSpy.mockRejectedValue(new ApiError(400, 'credentials must be an object'));
    renderPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Replace credentials' }));

    fillRow(1, 'token', SECRET);
    fireEvent.click(screen.getByRole('button', { name: 'Add field' }));
    fillRow(2, 'token', 'other');
    fireEvent.click(screen.getByRole('button', { name: 'Save credentials' }));
    expect(screen.getByRole('alert').textContent).toMatch(/listed more than once/);
    expect(apiFetchSpy).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Field name 2'), { target: { value: 'other' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save credentials' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('credentials must be an object'));
    expect(screen.getByDisplayValue(SECRET)).toBeTruthy();
    // The error text never echoes credential values.
    expect(screen.getByRole('alert').textContent).not.toContain(SECRET);
  });

  it('requires confirmation for rotation and explains it does not contact the provider', async () => {
    apiFetchSpy.mockRejectedValueOnce(new ApiError(400, 'No credentials are stored for this account'));
    apiFetchSpy.mockResolvedValueOnce(account());
    renderPanel();

    fireEvent.click(screen.getByRole('button', { name: 'Rotate encryption' }));
    const dialog = screen.getByRole('dialog', { name: 'Confirm credential rotation' });
    expect(dialog.textContent).toMatch(/re-encrypts the stored credentials/);
    expect(dialog.textContent).toMatch(/does not contact the OTA provider and does not test, renew or change/);
    expect(apiFetchSpy).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm rotation' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('No credentials are stored for this account'));

    fireEvent.click(screen.getByRole('button', { name: 'Confirm rotation' }));
    await screen.findByText(/re-encrypted with the current key\. The OTA provider was not contacted\./);
    expect(apiFetchSpy).toHaveBeenLastCalledWith('/properties/prop-1/ota/accounts/acc-1/credentials/rotate', {
      method: 'POST',
    });
  });

  it('requires confirmation before disconnecting and reports the deleted credentials', async () => {
    const disconnected = account({
      status: 'DISCONNECTED',
      credentialsConfigured: false,
      credentialsRevokedAt: '2026-12-04T13:00:00.000Z',
    });
    apiFetchSpy.mockResolvedValue(disconnected);
    const onAccountChanged = renderPanel();

    fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
    const dialog = screen.getByRole('dialog', { name: 'Confirm disconnect' });
    expect(dialog.textContent).toMatch(/permanently deletes the stored credentials/);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(apiFetchSpy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm disconnect' }));
    await screen.findByText('Account disconnected and stored credentials deleted.');
    expect(apiFetchSpy).toHaveBeenCalledWith('/properties/prop-1/ota/accounts/acc-1/disconnect', { method: 'POST' });
    expect(onAccountChanged).toHaveBeenCalledWith(disconnected);
  });
});

// ---------------------------------------------------------------------------
// Mappings
// ---------------------------------------------------------------------------

const base = {
  tenantId: 't1',
  propertyId: 'prop-1',
  accountId: 'acc-1',
  accountStatus: 'CONNECTED',
  provider: { id: 'pv-2', code: 'BOOKING_COM', name: 'Booking.com' },
  createdAt: '2026-12-04T09:00:00.000Z',
  updatedAt: '2026-12-04T09:00:00.000Z',
};
const RT_DLX = { id: 'rt-1', code: 'DLX', name: 'Deluxe King', isActive: true };
const RT_STD = { id: 'rt-2', code: 'STD', name: 'Standard Twin', isActive: true };
const RP_BAR = {
  id: 'rp-1',
  tenantId: 't1',
  propertyId: 'prop-1',
  roomTypeId: null,
  code: 'BAR',
  name: 'Best Available',
  description: null,
  mealPlan: 'ROOM_ONLY',
  isRefundable: true,
  isActive: true,
};

interface MappingState {
  propertyMapping: Record<string, unknown> | null;
  roomMappings: Record<string, unknown>[];
  ratePlanMappings: Record<string, unknown>[];
  roomTypes: typeof RT_DLX[];
  ratePlans?: typeof RP_BAR[];
}

function mappingRouter(state: MappingState, writes: Record<string, (init?: RequestInit) => unknown> = {}) {
  return async (path: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const key = `${method} ${path.replace('/properties/prop-1/ota/accounts/acc-1', '')}`;
    if (writes[key]) return writes[key](init);
    if (key === 'GET /property-mapping') {
      if (!state.propertyMapping) throw new ApiError(404, 'OTA property mapping not found');
      return state.propertyMapping;
    }
    if (key === 'GET /room-mappings') return state.roomMappings;
    if (key === 'GET /rate-plan-mappings') return state.ratePlanMappings;
    if (path === '/properties/prop-1/room-types?limit=100') {
      return { items: state.roomTypes, total: state.roomTypes.length, page: 1, limit: 100 };
    }
    if (path === '/properties/prop-1/rate-plans') return state.ratePlans ?? [RP_BAR];
    throw new Error(`Unexpected request in test: ${method} ${path}`);
  };
}

const activePropertyMapping = {
  ...base,
  id: 'pm-1',
  externalPropertyId: 'BK-100',
  externalPropertyName: null,
  status: 'ACTIVE',
};
const dlxRoomMapping = {
  ...base,
  id: 'rm-1',
  roomType: RT_DLX,
  externalRoomId: 'R-DLX',
  externalRoomName: 'Deluxe on Booking',
  status: 'ACTIVE',
};

describe('Phase 8D mapping management', () => {
  let apiFetchSpy: jest.SpyInstance;

  beforeEach(() => {
    apiFetchSpy = jest.spyOn(apiClient, 'apiFetch');
  });
  afterEach(() => apiFetchSpy.mockRestore());

  function renderPanel(canWriteMappings = true, onPropertyMappingChanged = jest.fn()) {
    render(
      <MappingsPanel
        propertyId="prop-1"
        account={account()}
        canWriteMappings={canWriteMappings}
        onPropertyMappingChanged={onPropertyMappingChanged}
      />,
    );
    return onPropertyMappingChanged;
  }

  it('treats a missing property mapping (404) as "Not mapped" and creates it', async () => {
    const state: MappingState = { propertyMapping: null, roomMappings: [], ratePlanMappings: [], roomTypes: [RT_DLX] };
    apiFetchSpy.mockImplementation(
      mappingRouter(state, {
        'PUT /property-mapping': () => {
          state.propertyMapping = activePropertyMapping;
          return activePropertyMapping;
        },
      }),
    );
    const onChanged = renderPanel();
    const pmRow = await screen.findByTestId('pm-row-acc-1');
    expect(within(pmRow).getByText('Not mapped')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    // Room types cannot be mapped yet: the backend requires an active property mapping.
    expect(screen.getByText('Requires an active property mapping on this account.')).toBeTruthy();

    fireEvent.click(within(pmRow).getByRole('button', { name: 'Map' }));
    fireEvent.change(within(pmRow).getByLabelText('External property ID'), { target: { value: 'BK-100' } });
    fireEvent.click(within(pmRow).getByRole('button', { name: 'Create property mapping' }));

    await screen.findByText('Property mapping saved.');
    expect(apiFetchSpy).toHaveBeenCalledWith('/properties/prop-1/ota/accounts/acc-1/property-mapping', {
      method: 'PUT',
      body: JSON.stringify({ externalPropertyId: 'BK-100', externalPropertyName: '' }),
    });
    expect(onChanged).toHaveBeenCalled();
    await waitFor(() => expect(within(pmRow).getByText('BK-100')).toBeTruthy());
    expect(screen.queryByText('Requires an active property mapping on this account.')).toBeNull();
  });

  it('keeps room-mapping input after a 409 and reloads current data without losing it', async () => {
    const state: MappingState = {
      propertyMapping: activePropertyMapping,
      roomMappings: [dlxRoomMapping],
      ratePlanMappings: [],
      roomTypes: [RT_DLX, RT_STD],
    };
    apiFetchSpy.mockImplementation(
      mappingRouter(state, {
        'PUT /room-mappings/rt-2': () => {
          throw new ApiError(
            409,
            'This external room ID is already mapped to another room type on this OTA account',
          );
        },
      }),
    );
    renderPanel();
    const stdRow = await screen.findByTestId('rm-row-rt-2');
    expect(within(stdRow).getByText('Map this room type before mapping its rate plans.')).toBeTruthy();

    fireEvent.click(within(stdRow).getAllByRole('button', { name: 'Map' })[0]);
    fireEvent.change(within(stdRow).getByLabelText('External room ID'), { target: { value: 'R-DLX' } });
    fireEvent.change(within(stdRow).getByLabelText(/External room name/), { target: { value: 'Twin' } });
    fireEvent.click(within(stdRow).getByRole('button', { name: 'Create room mapping' }));

    const alert = await within(stdRow).findByRole('alert');
    expect(alert.textContent).toMatch(/already mapped to another room type.*values you entered are kept/);
    const before = apiFetchSpy.mock.calls.length;
    fireEvent.click(within(alert).getByRole('button', { name: 'Reload current data' }));
    await waitFor(() => expect(apiFetchSpy.mock.calls.length).toBeGreaterThan(before));
    expect((within(stdRow).getByLabelText('External room ID') as HTMLInputElement).value).toBe('R-DLX');
    expect((within(stdRow).getByLabelText(/External room name/) as HTMLInputElement).value).toBe('Twin');
  });

  it('edits an existing room mapping, always sending the current name', async () => {
    const state: MappingState = {
      propertyMapping: activePropertyMapping,
      roomMappings: [dlxRoomMapping],
      ratePlanMappings: [],
      roomTypes: [RT_DLX],
    };
    apiFetchSpy.mockImplementation(
      mappingRouter(state, { 'PUT /room-mappings/rt-1': () => ({ ...dlxRoomMapping, externalRoomId: 'R-DLX-2' }) }),
    );
    renderPanel();
    const row = await screen.findByTestId('rm-row-rt-1');
    fireEvent.click(within(row).getAllByRole('button', { name: 'Edit' })[0]);
    fireEvent.change(within(row).getByLabelText('External room ID'), { target: { value: 'R-DLX-2' } });
    fireEvent.click(within(row).getByRole('button', { name: 'Save room mapping' }));
    await screen.findByText('Room mapping for Deluxe King saved.');
    expect(apiFetchSpy).toHaveBeenCalledWith('/properties/prop-1/ota/accounts/acc-1/room-mappings/rt-1', {
      method: 'PUT',
      body: JSON.stringify({ externalRoomId: 'R-DLX-2', externalRoomName: 'Deluxe on Booking' }),
    });
  });

  it('rejects invalid external IDs locally without calling the API', async () => {
    const state: MappingState = {
      propertyMapping: activePropertyMapping,
      roomMappings: [],
      ratePlanMappings: [],
      roomTypes: [RT_DLX],
    };
    apiFetchSpy.mockImplementation(mappingRouter(state));
    renderPanel();
    const row = await screen.findByTestId('rm-row-rt-1');
    const callsBefore = apiFetchSpy.mock.calls.length;
    fireEvent.click(within(row).getByRole('button', { name: 'Map' }));
    fireEvent.click(within(row).getByRole('button', { name: 'Create room mapping' }));
    expect(within(row).getByRole('alert').textContent).toBe('External room ID is required.');
    fireEvent.change(within(row).getByLabelText('External room ID'), { target: { value: 'A\u0007B' } });
    fireEvent.click(within(row).getByRole('button', { name: 'Create room mapping' }));
    expect(within(row).getByRole('alert').textContent).toMatch(/control characters/);
    expect(apiFetchSpy.mock.calls.length).toBe(callsBefore);
  });

  it('maps, activates and deactivates rate plans with readiness from the backend', async () => {
    const inactive = {
      ...base,
      id: 'rpm-1',
      roomType: RT_DLX,
      ratePlan: { id: 'rp-1', code: 'BAR', name: 'Best Available', roomTypeId: null, mealPlan: 'ROOM_ONLY', isRefundable: true, isActive: true },
      roomMapping: { id: 'rm-1', externalRoomId: 'R-DLX', externalRoomName: null, status: 'ACTIVE' },
      externalRatePlanId: 'BK-BAR',
      externalRatePlanName: null,
      status: 'INACTIVE',
      syncReadiness: { ready: false, blockers: ['MAPPING_INACTIVE'] },
    };
    const state: MappingState = {
      propertyMapping: activePropertyMapping,
      roomMappings: [dlxRoomMapping],
      ratePlanMappings: [inactive],
      roomTypes: [RT_DLX],
    };
    const ratePath = '/room-mappings/rt-1/rate-plan-mappings/rp-1';
    apiFetchSpy.mockImplementation(
      mappingRouter(state, {
        [`POST ${ratePath}/activate`]: () => {
          state.ratePlanMappings = [{ ...inactive, status: 'ACTIVE', syncReadiness: { ready: true, blockers: [] } }];
          return state.ratePlanMappings[0];
        },
        [`POST ${ratePath}/deactivate`]: () => {
          throw new ApiError(409, 'The rate-plan mapping was changed concurrently; retry the request');
        },
      }),
    );
    renderPanel();
    const row = await screen.findByTestId('rp-row-rt-1-rp-1');
    expect(within(row).getByText('Rate-plan mapping is inactive')).toBeTruthy();
    expect(within(row).getByText(/All room types/)).toBeTruthy();

    fireEvent.click(within(row).getByRole('button', { name: 'Activate' }));
    await screen.findByText('Rate-plan mapping for Best Available activated.');
    expect(apiFetchSpy).toHaveBeenCalledWith(`/properties/prop-1/ota/accounts/acc-1${ratePath}/activate`, {
      method: 'POST',
    });
    await waitFor(() => expect(within(row).getByText('Mapping complete')).toBeTruthy());

    fireEvent.click(within(row).getByRole('button', { name: 'Deactivate' }));
    await waitFor(() =>
      expect(within(row).getByRole('alert').textContent).toMatch(/changed concurrently.*values you entered are kept/),
    );
  });

  it('offers only deactivation for inactive room types and rate plans (backend refuses map/reactivate)', async () => {
    const RT_OLD = { id: 'rt-3', code: 'OLD', name: 'Retired Room', isActive: false };
    const RT_GONE = { id: 'rt-4', code: 'GONE', name: 'Closed Wing', isActive: false };
    const RP_LEGACY = { ...RP_BAR, id: 'rp-2', code: 'LEGACY', name: 'Legacy Plan', isActive: false };
    const oldRoomMapping = { ...dlxRoomMapping, id: 'rm-3', roomType: RT_OLD, externalRoomId: 'R-OLD' };
    const state: MappingState = {
      propertyMapping: activePropertyMapping,
      roomMappings: [dlxRoomMapping, oldRoomMapping],
      ratePlanMappings: [],
      roomTypes: [RT_DLX, RT_OLD, RT_GONE],
      ratePlans: [RP_BAR, RP_LEGACY],
    };
    apiFetchSpy.mockImplementation(mappingRouter(state));
    renderPanel();

    // Inactive room type with an active mapping: only Deactivate.
    const oldRow = await screen.findByTestId('rm-row-rt-3');
    const oldOwnButtons = within(oldRow)
      .getAllByRole('button')
      .filter((b) => !within(oldRow).queryAllByTestId(/^rp-row-/).some((rp) => rp.contains(b)));
    expect(oldOwnButtons.map((b) => b.textContent)).toEqual(['Deactivate']);

    // Inactive, unmapped room type: no Map button at all.
    const goneRow = screen.getByTestId('rm-row-rt-4');
    expect(within(goneRow).queryByRole('button')).toBeNull();
    expect(within(goneRow).getByText('Room type is inactive; it cannot be mapped or reactivated.')).toBeTruthy();

    // Inactive rate plan under an active room mapping: no Map; active plan still mappable.
    const legacyRow = screen.getByTestId('rp-row-rt-1-rp-2');
    expect(within(legacyRow).queryByRole('button')).toBeNull();
    expect(within(screen.getByTestId('rp-row-rt-1-rp-1')).getByRole('button', { name: 'Map' })).toBeTruthy();
  });

  it('shows the empty state when the property has no room types, and hides edits when read-only', async () => {
    const state: MappingState = { propertyMapping: activePropertyMapping, roomMappings: [], ratePlanMappings: [], roomTypes: [] };
    apiFetchSpy.mockImplementation(mappingRouter(state));
    renderPanel(false);
    await screen.findByText(/This property has no room types yet/);
    expect(screen.queryByRole('button', { name: /Edit|Map|Activate|Deactivate/ })).toBeNull();
  });
});
