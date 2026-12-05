import React from 'react';
import { render, screen } from '@testing-library/react';
import { UserRole } from '@mint/shared';
import { MINT_NAV_ITEMS, Sidebar } from './sidebar';

jest.mock('next/navigation', () => ({
  usePathname: () => '/',
}));

const mockUseAuth = jest.fn();
jest.mock('@/components/auth/auth-provider', () => ({
  useAuth: () => mockUseAuth(),
}));

describe('Sidebar', () => {
  it('renders MINT branding and hotel links for TENANT_OWNER, hiding Master Admin', () => {
    mockUseAuth.mockReturnValue({
      user: {
        id: 'u1',
        tenantId: 't1',
        email: 'owner@hotel.test',
        fullName: 'Hotel Owner',
        role: UserRole.TENANT_OWNER,
        propertyIds: ['p1'],
      },
    });

    render(<Sidebar open={true} onClose={() => {}} />);

    expect(screen.getByText('MINT')).toBeTruthy();
    expect(screen.getByText('OTA Channel Manager')).toBeTruthy();
    expect(screen.getByText('Settings')).toBeTruthy();
    expect(screen.getByText('OTA Channels')).toBeTruthy();
    expect(screen.queryByText('Master Admin')).toBeNull();
  });

  it('shows OTA Channels only to roles with ota_accounts:read', () => {
    mockUseAuth.mockReturnValue({
      user: {
        id: 'u3',
        tenantId: null,
        email: 'admin@mint.test',
        fullName: 'Platform Admin',
        role: UserRole.MINT_MASTER_ADMIN,
        propertyIds: [],
      },
    });

    render(<Sidebar open={true} onClose={() => {}} />);

    expect(screen.queryByText('OTA Channels')).toBeNull();
    expect(MINT_NAV_ITEMS.find((item) => item.href === '/channels')?.requiredPermission).toBe(
      'ota_accounts:read',
    );
  });

  it('hides Settings for STAFF role and does not include Phase 2 PMS items', () => {
    mockUseAuth.mockReturnValue({
      user: {
        id: 'u2',
        tenantId: 't1',
        email: 'staff@hotel.test',
        fullName: 'Hotel Staff',
        role: UserRole.STAFF,
        propertyIds: ['p1'],
      },
    });

    render(<Sidebar open={true} onClose={() => {}} />);

    expect(screen.queryByText('Settings')).toBeNull();
    const labels = MINT_NAV_ITEMS.map((item) => item.label.toLowerCase());
    expect(labels).not.toContain('housekeeping');
    expect(labels).not.toContain('front desk');
    expect(labels).not.toContain('check-in');
  });
});
