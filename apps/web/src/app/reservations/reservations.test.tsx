import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  Permission,
  PropertyType,
  ReservationSource,
  ReservationStatus,
  UserRole,
} from '@mint/shared';
import ReservationsPage from './page';
import { ReservationDetailPanel } from '@/components/reservations/reservation-detail-panel';
import * as apiClient from '@/lib/api-client';

const mockHasPermission = jest.fn();
jest.mock('@/components/auth/auth-provider', () => ({
  useAuth: () => ({
    user: {
      id: 'u1',
      tenantId: 't1',
      email: 'mgr@hotel.test',
      fullName: 'Manager',
      role: UserRole.PROPERTY_MANAGER,
      propertyIds: ['prop-1'],
    },
    hasPermission: mockHasPermission,
  }),
}));

jest.mock('next/link', () => {
  return function MockLink({ children, href }: { children: React.ReactNode; href: string }) {
    return <a href={href}>{children}</a>;
  };
});

const SAMPLE_PROPERTIES = {
  items: [
    {
      id: 'prop-1',
      tenantId: 't1',
      name: 'MINT Goa Resort',
      propertyType: PropertyType.RESORT,
      timezone: 'Asia/Kolkata',
      currency: 'INR',
      countryCode: 'IN',
      city: 'Goa',
      address: null,
      contactEmail: null,
      contactPhone: null,
      isActive: true,
    },
  ],
  total: 1,
  page: 1,
  limit: 50,
};

const SAMPLE_ROOM_TYPES = {
  items: [
    {
      id: 'rt-1',
      tenantId: 't1',
      propertyId: 'prop-1',
      code: 'DLX',
      name: 'Deluxe King',
      description: null,
      totalPhysicalRooms: 5,
      baseOccupancy: 2,
      maxOccupancy: 3,
      maxAdults: 2,
      maxChildren: 1,
      defaultBaseRate: 5000,
      isActive: true,
    },
  ],
  total: 1,
  page: 1,
  limit: 50,
};

const SAMPLE_RESERVATION_DETAIL = {
  id: 'res-1',
  reservationCode: 'MINT-20261210-AA11BB',
  tenantId: 't1',
  propertyId: 'prop-1',
  source: ReservationSource.DIRECT,
  externalReservationId: null,
  status: ReservationStatus.CONFIRMED,
  checkInDate: '2026-12-10',
  checkOutDate: '2026-12-12',
  nights: 2,
  currency: 'INR',
  totalAmount: 10000,
  guestName: 'Aarav Mehta',
  guestEmail: 'aarav@example.com',
  guestPhone: '+919800000001',
  specialRequests: 'Early check-in',
  bookedAt: '2026-12-03T10:00:00.000Z',
  cancelledAt: null,
  cancellationReason: null,
  version: 1,
  rooms: [
    {
      id: 'rr-1',
      tenantId: 't1',
      reservationId: 'res-1',
      roomTypeId: 'rt-1',
      ratePlanId: null,
      quantity: 1,
      adults: 2,
      children: 0,
      nightlyRates: [
        { date: '2026-12-10', baseRate: 5000, currency: 'INR' },
        { date: '2026-12-11', baseRate: 5000, currency: 'INR' },
      ],
      subtotalAmount: 10000,
    },
  ],
  events: [],
  history: [
    { id: 'h-1', action: 'RESERVATION_CREATED', actorUserId: 'u1', createdAt: '2026-12-03T10:00:00.000Z' },
  ],
};

describe('Phase 7E Reservation Management Frontend', () => {
  let apiFetchSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    mockHasPermission.mockImplementation(() => true);
    apiFetchSpy = jest.spyOn(apiClient, 'apiFetch');
    Object.defineProperty(global, 'crypto', {
      value: { randomUUID: jest.fn(() => 'uuid-fixed-1').mockImplementationOnce(() => 'uuid-1').mockImplementationOnce(() => 'uuid-2') },
      configurable: true,
    });
  });

  afterEach(() => {
    apiFetchSpy.mockRestore();
  });

  it('loads reservations, supports search/status filter/pagination, and shows empty state', async () => {
    apiFetchSpy.mockImplementation(async (path: string) => {
      if (path.startsWith('/properties?')) return SAMPLE_PROPERTIES;
      if (path.includes('/room-types')) return SAMPLE_ROOM_TYPES;
      if (path.includes('/rate-plans')) return [];
      if (path.includes('/reservations?')) {
        if (path.includes('search=Missing')) {
          return { items: [], total: 0, page: 1, limit: 10 };
        }
        return {
          items: [SAMPLE_RESERVATION_DETAIL],
          total: 15,
          page: path.includes('page=2') ? 2 : 1,
          limit: 10,
        };
      }
      return {};
    });

    render(<ReservationsPage />);

    await waitFor(() => {
      expect(screen.getByText('MINT-20261210-AA11BB')).toBeTruthy();
      expect(screen.getByText('Aarav Mehta')).toBeTruthy();
    });

    // Pagination Next
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() => {
      expect(apiFetchSpy).toHaveBeenCalledWith(expect.stringContaining('page=2'));
    });

    // Search triggers empty state
    fireEvent.change(screen.getByLabelText('Search Code or Guest'), {
      target: { value: 'Missing' },
    });
    await waitFor(() => {
      expect(screen.getByText('No reservations found')).toBeTruthy();
    });
  });

  it('renders API error state with Retry button and recovers on retry', async () => {
    let fail = true;
    apiFetchSpy.mockImplementation(async (path: string) => {
      if (path.startsWith('/properties?')) return SAMPLE_PROPERTIES;
      if (path.includes('/room-types')) return SAMPLE_ROOM_TYPES;
      if (path.includes('/rate-plans')) return [];
      if (path.includes('/reservations?')) {
        if (fail) throw new Error('Network timeout');
        return { items: [SAMPLE_RESERVATION_DETAIL], total: 1, page: 1, limit: 10 };
      }
      return {};
    });

    render(<ReservationsPage />);

    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('Network timeout');
    });

    fail = false;
    fireEvent.click(screen.getByRole('button', { name: /Retry/i }));

    await waitFor(() => {
      expect(screen.getByText('MINT-20261210-AA11BB')).toBeTruthy();
    });
  });

  it('hides write actions for VIEWER role while displaying detail and snapshots', () => {
    mockHasPermission.mockImplementation(
      (perm: Permission) => perm === Permission.RESERVATIONS_READ,
    );

    render(
      <ReservationDetailPanel
        propertyId="prop-1"
        reservation={SAMPLE_RESERVATION_DETAIL}
        roomTypes={SAMPLE_ROOM_TYPES.items}
        ratePlans={[]}
        onUpdated={jest.fn()}
      />,
    );

    expect(screen.getByText('MINT-20261210-AA11BB')).toBeTruthy();
    expect(screen.getByText(/2026-12-10: INR 5000.00/)).toBeTruthy();
    expect(screen.getByText('RESERVATION_CREATED')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Modify/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Cancel Reservation/i })).toBeNull();
  });

  it('handles modification, stale-version 409 conflict, and reuses idempotency-key on uncertain retry', async () => {
    const onUpdated = jest.fn().mockResolvedValue(undefined);
    let attempt = 0;

    apiFetchSpy.mockImplementation(async () => {
      attempt += 1;
      if (attempt === 1) {
        throw new Error('Reservation was modified concurrently (expected version 1, actual 2)');
      }
      return { ...SAMPLE_RESERVATION_DETAIL, version: 2, status: ReservationStatus.MODIFIED };
    });

    render(
      <ReservationDetailPanel
        propertyId="prop-1"
        reservation={SAMPLE_RESERVATION_DETAIL}
        roomTypes={SAMPLE_ROOM_TYPES.items}
        ratePlans={[]}
        onUpdated={onUpdated}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Modify/i }));
    fireEvent.click(screen.getByRole('button', { name: /Save Changes/i }));

    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('modified concurrently');
    });

    // Retry same submission without editing fields -> MUST reuse exact same idempotency-key
    fireEvent.click(screen.getByRole('button', { name: /Save Changes/i }));

    await waitFor(() => {
      expect(onUpdated).toHaveBeenCalledTimes(1);
    });

    const firstHeaders = apiFetchSpy.mock.calls[0][1].headers as Record<string, string>;
    const secondHeaders = apiFetchSpy.mock.calls[1][1].headers as Record<string, string>;
    expect(firstHeaders['idempotency-key']).toBe(secondHeaders['idempotency-key']);
    expect(JSON.parse(apiFetchSpy.mock.calls[0][1].body).expectedVersion).toBe(1);
  });

  it('requires explicit cancellation confirmation and handles success and failure', async () => {
    const onUpdated = jest.fn().mockResolvedValue(undefined);
    apiFetchSpy.mockRejectedValueOnce(new Error('Insufficient permissions or conflict'));
    apiFetchSpy.mockResolvedValueOnce({
      ...SAMPLE_RESERVATION_DETAIL,
      status: ReservationStatus.CANCELLED,
      version: 2,
    });

    render(
      <ReservationDetailPanel
        propertyId="prop-1"
        reservation={SAMPLE_RESERVATION_DETAIL}
        roomTypes={SAMPLE_ROOM_TYPES.items}
        ratePlans={[]}
        onUpdated={onUpdated}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Cancel Reservation/i }));
    expect(screen.getByRole('dialog', { name: /Cancel Reservation Confirmation/i })).toBeTruthy();

    fireEvent.change(screen.getByLabelText(/Cancellation Reason/i), {
      target: { value: 'Plan changed' },
    });

    // First attempt fails
    fireEvent.click(screen.getByRole('button', { name: /Confirm Cancellation/i }));
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('Insufficient permissions or conflict');
    });

    // Retry succeeds and reuses idempotency-key
    fireEvent.click(screen.getByRole('button', { name: /Confirm Cancellation/i }));
    await waitFor(() => {
      expect(onUpdated).toHaveBeenCalledTimes(1);
    });

    const h1 = apiFetchSpy.mock.calls[0][1].headers as Record<string, string>;
    const h2 = apiFetchSpy.mock.calls[1][1].headers as Record<string, string>;
    expect(h1['idempotency-key']).toBe(h2['idempotency-key']);
  });
});

