'use client';

import React from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  BarChart3,
  Building2,
  CalendarRange,
  CheckSquare,
  CreditCard,
  Globe,
  Hotel,
  LayoutDashboard,
  RefreshCw,
  Settings,
  ShieldCheck,
  Tag,
  X,
} from 'lucide-react';
import { Permission, UserRole, hasAllPermissions } from '@mint/shared';
import { useAuth } from '@/components/auth/auth-provider';
import { cn } from '@/lib/utils';

export interface NavItem {
  label: string;
  href: string;
  icon: React.ComponentType<{ className?: string }>;
  requiredPermission?: Permission;
  masterAdminOnly?: boolean;
}

export const MINT_NAV_ITEMS: NavItem[] = [
  { label: 'Dashboard', href: '/', icon: LayoutDashboard },
  { label: 'Properties', href: '/properties', icon: Building2, requiredPermission: Permission.PROPERTIES_READ },
  { label: 'Inventory', href: '/inventory', icon: CalendarRange },
  { label: 'Rates & Plans', href: '/rates', icon: Tag },
  { label: 'Pricing Approval', href: '/approvals', icon: CheckSquare },
  { label: 'Reservations', href: '/reservations', icon: Hotel },
  { label: 'OTA Channels', href: '/channels', icon: Globe, requiredPermission: Permission.OTA_ACCOUNTS_READ },
  { label: 'Sync Logs', href: '/sync-logs', icon: RefreshCw },
  { label: 'Revenue Reports', href: '/reports', icon: BarChart3 },
  { label: 'Subscription', href: '/subscription', icon: CreditCard, requiredPermission: Permission.SUBSCRIPTION_READ },
  { label: 'Settings', href: '/settings', icon: Settings, requiredPermission: Permission.USERS_READ },
  { label: 'Master Admin', href: '/admin', icon: ShieldCheck, masterAdminOnly: true },
];

interface SidebarProps {
  open: boolean;
  onClose: () => void;
}

export function Sidebar({ open, onClose }: SidebarProps) {
  const pathname = usePathname();
  const { user } = useAuth();

  const visibleItems = MINT_NAV_ITEMS.filter((item) => {
    if (item.masterAdminOnly) {
      return user?.role === UserRole.MINT_MASTER_ADMIN;
    }
    if (item.requiredPermission && user) {
      return hasAllPermissions(user.role, [item.requiredPermission]);
    }
    return true;
  });

  return (
    <>
      {open && (
        <div
          className="fixed inset-0 z-40 bg-black/40 lg:hidden"
          onClick={onClose}
          aria-hidden="true"
        />
      )}
      <aside
        className={cn(
          'fixed inset-y-0 left-0 z-50 flex w-64 flex-col bg-mint-900 text-white transition-transform duration-200 lg:static lg:translate-x-0',
          open ? 'translate-x-0' : '-translate-x-full',
        )}
      >
        <div className="flex h-16 items-center justify-between border-b border-white/10 px-5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-400/20 font-bold text-emerald-200">
              M
            </div>
            <div>
              <span className="text-base font-semibold tracking-wide">MINT</span>
              <p className="text-[11px] text-emerald-200/80">OTA Channel Manager</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-emerald-100 hover:bg-white/10 lg:hidden"
            aria-label="Close navigation"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <nav className="flex-1 space-y-1 overflow-y-auto px-3 py-4" aria-label="Primary Navigation">
          {visibleItems.map((item) => {
            const Icon = item.icon;
            const isActive = pathname === item.href;
            return (
              <Link
                key={item.href}
                href={item.href}
                onClick={onClose}
                className={cn(
                  'flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors',
                  isActive
                    ? 'bg-white/15 text-white'
                    : 'text-emerald-100/80 hover:bg-white/10 hover:text-white',
                )}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span>{item.label}</span>
              </Link>
            );
          })}
        </nav>

        <div className="border-t border-white/10 p-4 text-xs text-emerald-200/75">
          Phase 1 Foundation · v0.1.0
        </div>
      </aside>
    </>
  );
}

