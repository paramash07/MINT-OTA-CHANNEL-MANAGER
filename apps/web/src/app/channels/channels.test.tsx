import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Permission, PropertyType, UserRole } from '@mint/shared';
import ChannelsPage from './page';
import * as apiClient from '@/lib/api-client';
import { ApiError } from '@/lib/api-client';

const ALL_PERMISSIONS = [
  Permission.OTA_ACCOUNTS_READ,
  Permission.OTA_ACCOUNTS_WRITE,
  Permission.OTA_MAPPINGS_READ,
  Permission.OTA_MAPPINGS_WRITE,
];
let granted: Permission[] = ALL_PERMISSIONS;

jest.mock('@/components/auth/auth-provider', () => ({
  useAuth: () => ({
    user: {
      id: 'u1',
      tenantId: 't1',
      email: 'mgr@hotel.test',
      fullName: 'Manager',
      role: UserRole.PROPERTY_MANAGER,
      propertyIds: ['prop-1', 'prop-2'],
    },
    hasPermission: (p: Permission) => granted.includes(p),
  }),
}));

const property = (id: string, name: string) => ({
  id,
  tenantId: 't1',
  name,
  propertyType: PropertyType.HOTEL,
  timezone: 'Asia/Kolkata',
  currency: 'INR',
  countryCode: 'IN',
  city: 'Goa',
  address: null,
  contactEmail: null,
  contactPhone: null,
  isActive: true,
});

const PROPERTIES = { items: [property('prop-1', 'MINT Goa'), property('prop-2', 'MINT Pune')], total: 2, page: 1, limit: 50 };
const PROVIDERS = [
  { id: 'pv-1', code: 'AGODA', name: 'Agoda', description: null, capabilities: null },
  { id: 'pv-2', code: 'BOOKING_COM', name: 'Booking.com', description: null, capabilities: null },
];

function account(overrides: Record<string, unknown> = {}) {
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
    propertyMappings: [{ externalPropertyId: 'BK-100', externalPropertyName: 'Goa on Booking', status: 'ACTIVE' }],
    createdAt: '2026-12-04T09:00:00.000Z',
    updatedAt: '2026-12-04T10:00:00.000Z',
    ...overrides,
  };
}

const mappingBase = {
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
const ratePlan = (id: string, code: string, name: string, roomTypeId: string | null) => ({
  id,
  tenantId: 't1',
  propertyId: 'prop-1',
  roomTypeId,
  code,
  name,
  description: null,
  mealPlan: 'ROOM_ONLY',
  isRefundable: true,
  isActive: true,
});
const RATE_PLANS = [
  ratePlan('rp-1', 'BAR', 'Best Available', null),
  ratePlan('rp-2', 'DLXBB', 'Deluxe Breakfast', 'rt-1'),
  ratePlan('rp-3', 'STDNR', 'Standard Non-refundable', 'rt-2'),
];
const roomMapping = (rt: typeof RT_DLX, externalRoomId: string, status = 'ACTIVE') => ({
  ...mappingBase,
  id: `rm-${rt.id}`,
  roomType: rt,
  externalRoomId,
  externalRoomName: null,
  status,
});
const ratePlanMapping = (
  rt: typeof RT_DLX,
  rpIndex: number,
  externalRatePlanId: string,
  status: string,
  syncReadiness: { ready: boolean; blockers: string[] },
) => {
  const rp = RATE_PLANS[rpIndex];
  return {
    ...mappingBase,
    id: `rpm-${rt.id}-${rp.id}`,
    roomType: rt,
    ratePlan: {
      id: rp.id,
      code: rp.code,
      name: rp.name,
      roomTypeId: rp.roomTypeId,
      mealPlan: rp.mealPlan,
      isRefundable: rp.isRefundable,
      isActive: rp.isActive,
    },
    roomMapping: { id: `rm-${rt.id}`, externalRoomId: 'R', externalRoomName: null, status: 'ACTIVE' },
    externalRatePlanId,
    externalRatePlanName: null,
    status,
    syncReadiness,
  };
};

type Handler = (path: string, init?: RequestInit) => unknown;

function router(overrides: Record<string, Handler> = {}) {
  return async (path: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const key = `${method} ${path}`;
    if (overrides[key]) return overrides[key](path, init);
    if (path === '/properties?limit=50') return PROPERTIES;
    if (path.endsWith('/ota/providers')) return PROVIDERS;
    if (path === '/properties/prop-1/ota/accounts' && method === 'GET') return [account()];
    if (path === '/properties/prop-2/ota/accounts' && method === 'GET') return [];
    if (path.endsWith('/property-mapping') && method === 'GET') {
      return {
        ...mappingBase,
        id: 'pm-1',
        externalPropertyId: 'BK-100',
        externalPropertyName: 'Goa on Booking',
        status: 'ACTIVE',
      };
    }
    if (path.endsWith('/room-mappings') && method === 'GET') {
      return [roomMapping(RT_DLX, 'R-DLX')];
    }
    if (path.endsWith('/rate-plan-mappings') && method === 'GET') {
      return [
        ratePlanMapping(RT_DLX, 0, 'BK-BAR', 'ACTIVE', { ready: true, blockers: [] }),
        ratePlanMapping(RT_DLX, 1, 'BK-DLXBB', 'INACTIVE', {
          ready: false,
          blockers: ['MAPPING_INACTIVE', 'ACCOUNT_NOT_CONNECTED'],
        }),
      ];
    }
    if (path.includes('/room-types?')) return { items: [RT_DLX, RT_STD], total: 2, page: 1, limit: 100 };
    if (path.endsWith('/rate-plans')) return RATE_PLANS;
    throw new Error(`Unexpected request in test: ${key}`);
  };
}

describe('Phase 8D OTA Channels page', () => {
  let apiFetchSpy: jest.SpyInstance;

  beforeEach(() => {
    granted = ALL_PERMISSIONS;
    apiFetchSpy = jest.spyOn(apiClient, 'apiFetch');
  });

  afterEach(() => {
    apiFetchSpy.mockRestore();
  });

  async function renderLoaded() {
    render(<ChannelsPage />);
    await screen.findByText('Mappings · Booking.com');
    await screen.findByLabelText('Rate plans for Deluxe King');
  }

  it('lists providers and accounts with truthful, non-simulated status wording', async () => {
    apiFetchSpy.mockImplementation(router());
    await renderLoaded();

    expect(screen.getAllByText('Account enabled').length).toBeGreaterThan(0);
    expect(screen.getByText('Connection not verified')).toBeTruthy();
    expect(screen.getByText('Synchronization not started')).toBeTruthy();
    expect(screen.getByText(/Credentials stored/)).toBeTruthy();
    // Never claim a live connection or sync result.
    expect(screen.queryByText(/^Connected$/i)).toBeNull();
    expect(screen.queryByText(/^Verified$/i)).toBeNull();
    expect(screen.queryByText(/\bsynced\b/i)).toBeNull();
    expect(screen.queryAllByText(/^Active$/).length).toBeGreaterThan(0); // mapping status only
    expect(within(screen.getByLabelText('OTA channel accounts')).queryByText('Active')).toBeNull();

    const catalog = screen.getByLabelText('OTA provider catalog');
    expect(within(catalog).getByText('Account added')).toBeTruthy();
    expect(within(catalog).getByRole('button', { name: 'Add Agoda account' })).toBeTruthy();
  });

  it('shows rate plans applicable to each room type, readiness and blockers', async () => {
    apiFetchSpy.mockImplementation(
      router({
        'GET /properties/prop-1/ota/accounts/acc-1/room-mappings': () => [
          roomMapping(RT_DLX, 'R-DLX'),
          roomMapping(RT_STD, 'R-STD'),
        ],
      }),
    );
    render(<ChannelsPage />);
    const dlx = await screen.findByLabelText('Rate plans for Deluxe King');
    const std = await screen.findByLabelText('Rate plans for Standard Twin');

    // A rate plan with roomTypeId null applies to every room type.
    expect(within(dlx).getByText('Best Available (BAR)')).toBeTruthy();
    expect(within(std).getByText('Best Available (BAR)')).toBeTruthy();
    expect(within(dlx).getByText('Deluxe Breakfast (DLXBB)')).toBeTruthy();
    expect(within(dlx).queryByText('Standard Non-refundable (STDNR)')).toBeNull();
    expect(within(std).queryByText('Deluxe Breakfast (DLXBB)')).toBeNull();

    expect(within(dlx).getByText('Mapping complete')).toBeTruthy();
    expect(within(dlx).getByText(/Nothing has been sent to the OTA/)).toBeTruthy();
    const blockers = within(dlx).getByLabelText('Sync readiness blockers');
    expect(within(blockers).getByText('Rate-plan mapping is inactive')).toBeTruthy();
    expect(within(blockers).getByText('OTA account is not enabled')).toBeTruthy();
  });

  it('shows the empty state and recovers from a load error with Retry', async () => {
    let fail = true;
    apiFetchSpy.mockImplementation(
      router({
        'GET /properties/prop-1/ota/accounts': () => {
          if (fail) throw new ApiError(500, 'Database unavailable');
          return [];
        },
      }),
    );
    render(<ChannelsPage />);
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Database unavailable'));

    fail = false;
    fireEvent.click(screen.getByRole('button', { name: /Retry/ }));
    await screen.findByText('No OTA accounts yet');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('resets account and mapping state when the property changes', async () => {
    apiFetchSpy.mockImplementation(router());
    await renderLoaded();

    fireEvent.change(screen.getByLabelText('Property'), { target: { value: 'prop-2' } });
    await screen.findByText('No OTA accounts yet');
    expect(screen.queryByText('Mappings · Booking.com')).toBeNull();
    expect(apiFetchSpy).toHaveBeenCalledWith('/properties/prop-2/ota/accounts');
    expect(apiFetchSpy).toHaveBeenCalledWith('/properties/prop-2/ota/providers');
  });

  it('only offers properties returned by the backend for this user', async () => {
    apiFetchSpy.mockImplementation(
      router({ 'GET /properties?limit=50': () => ({ ...PROPERTIES, items: [PROPERTIES.items[1]], total: 1 }) }),
    );
    render(<ChannelsPage />);
    await screen.findByText('No OTA accounts yet');
    const options = within(screen.getByLabelText('Property')).getAllByRole('option');
    expect(options.map((o) => o.textContent)).toEqual(['MINT Pune']);
    expect(apiFetchSpy).not.toHaveBeenCalledWith('/properties/prop-1/ota/accounts');
  });

  it('hides all write controls for read-only roles', async () => {
    granted = [Permission.OTA_ACCOUNTS_READ, Permission.OTA_MAPPINGS_READ];
    apiFetchSpy.mockImplementation(router());
    await renderLoaded();

    for (const name of [/Add account/, /Enable account/, /Disable account/, /credentials/i, /Rotate/, /Disconnect/, /^Map$/, /^Edit$/, /^Activate$/, /^Deactivate$/]) {
      expect(screen.queryByRole('button', { name })).toBeNull();
    }
    expect(screen.queryByRole('button', { name: 'Add Agoda account' })).toBeNull();
    expect(screen.getByText(/Changing them requires the OTA mappings write permission/)).toBeTruthy();
  });

  it('keeps account and mapping permissions separate', async () => {
    granted = [Permission.OTA_ACCOUNTS_READ, Permission.OTA_ACCOUNTS_WRITE];
    apiFetchSpy.mockImplementation(router());
    render(<ChannelsPage />);
    await screen.findByText('You do not have permission to view OTA mappings.');
    expect(screen.getByRole('button', { name: 'Disable account' })).toBeTruthy();
    const paths = apiFetchSpy.mock.calls.map((c) => c[0] as string);
    expect(paths.some((p) => p.includes('mapping'))).toBe(false);

    // The create form omits mapping fields without ota_mappings:write.
    fireEvent.click(screen.getByRole('button', { name: /Add account/ }));
    expect(screen.queryByLabelText(/External property ID/)).toBeNull();
  });

  it('shows a no-permission card without calling the API when accounts are not readable', () => {
    granted = [];
    apiFetchSpy.mockImplementation(router());
    render(<ChannelsPage />);
    expect(screen.getByText('You do not have permission to view OTA channel accounts.')).toBeTruthy();
    expect(apiFetchSpy).not.toHaveBeenCalled();
  });

  it('creates an account, keeping all input (including credentials) after a 409', async () => {
    let attempt = 0;
    const created = account({
      id: 'acc-2',
      provider: { id: 'pv-1', code: 'AGODA', name: 'Agoda' },
      status: 'DISCONNECTED',
      propertyMappings: [],
    });
    apiFetchSpy.mockImplementation(
      router({
        'POST /properties/prop-1/ota/accounts': () => {
          attempt += 1;
          if (attempt === 1) {
            throw new ApiError(
              409,
              'This external property ID is already actively mapped to another property for this OTA provider',
            );
          }
          return created;
        },
      }),
    );
    await renderLoaded();

    fireEvent.click(screen.getByRole('button', { name: 'Add Agoda account' }));
    const form = screen.getByRole('form', { name: 'Add OTA channel account' });
    fireEvent.change(within(form).getByLabelText(/External property ID/), { target: { value: 'AG-1' } });
    fireEvent.click(within(form).getByLabelText('Enter credentials now'));
    fireEvent.change(within(form).getByLabelText('Field name 1'), { target: { value: 'apiKey' } });
    fireEvent.change(within(form).getByLabelText('Value 1'), { target: { value: 'top-secret-value' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Create account' }));

    await waitFor(() => expect(within(form).getByRole('alert').textContent).toMatch(/already actively mapped.*values you entered are kept/));
    expect((within(form).getByLabelText(/External property ID/) as HTMLInputElement).value).toBe('AG-1');
    expect((within(form).getByLabelText('Value 1') as HTMLInputElement).value).toBe('top-secret-value');
    expect(within(form).getByRole('button', { name: 'Reload current data' })).toBeTruthy();

    fireEvent.click(within(form).getByRole('button', { name: 'Create account' }));
    await screen.findByText(/Agoda account created\. It is not enabled and no connection has been made\./);

    const posts = apiFetchSpy.mock.calls.filter((c) => c[1]?.method === 'POST');
    expect(JSON.parse(posts[1][1].body)).toEqual({
      providerCode: 'AGODA',
      externalPropertyId: 'AG-1',
      credentials: { apiKey: 'top-secret-value' },
    });
    expect(screen.queryByRole('form', { name: 'Add OTA channel account' })).toBeNull();
    expect(screen.queryByDisplayValue('top-secret-value')).toBeNull();
  });

  it('enables an account with stored credentials without claiming a verified connection', async () => {
    apiFetchSpy.mockImplementation(
      router({
        'GET /properties/prop-1/ota/accounts': () => [account({ status: 'DISABLED' })],
        'POST /properties/prop-1/ota/accounts/acc-1/activate': () => account(),
      }),
    );
    render(<ChannelsPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Enable account' }));
    const status = await screen.findByText(/Account enabled\. The connection has not been verified/);
    expect(status.closest('[role="status"]')).not.toBeNull();
    expect(screen.getByText('Connection not verified')).toBeTruthy();
    // Readiness depends on account status, so mappings are refetched.
    await waitFor(() =>
      expect(
        apiFetchSpy.mock.calls.filter((c) => c[0] === '/properties/prop-1/ota/accounts/acc-1/rate-plan-mappings').length,
      ).toBeGreaterThanOrEqual(2),
    );
  });

  it('disables Enable when no credentials are stored', async () => {
    apiFetchSpy.mockImplementation(
      router({
        'GET /properties/prop-1/ota/accounts': () => [
          account({ status: 'DISCONNECTED', credentialsConfigured: false, credentialsRevokedAt: '2026-12-04T11:00:00.000Z' }),
        ],
      }),
    );
    render(<ChannelsPage />);
    const enable = (await screen.findByRole('button', { name: 'Enable account' })) as HTMLButtonElement;
    expect(enable.disabled).toBe(true);
    expect(screen.getByText(/No credentials stored · revoked/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Enter credentials' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Rotate encryption' })).toBeNull();
  });

  it('reports a backend 403 when the UI allowed an action', async () => {
    apiFetchSpy.mockImplementation(
      router({
        'POST /properties/prop-1/ota/accounts/acc-1/deactivate': () => {
          throw new ApiError(403, 'You do not have access to this property');
        },
      }),
    );
    await renderLoaded();
    fireEvent.click(screen.getByRole('button', { name: 'Disable account' }));
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toMatch(/don't have permission.*You do not have access to this property/),
    );
    expect(screen.getAllByText('Account enabled').length).toBeGreaterThan(0);
  });

  it('reports an expired session (401) on mapping load', async () => {
    apiFetchSpy.mockImplementation(
      router({
        'GET /properties/prop-1/ota/accounts/acc-1/room-mappings': () => {
          throw new ApiError(401, 'Invalid or expired access token');
        },
      }),
    );
    render(<ChannelsPage />);
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/session has expired/));
  });
});
