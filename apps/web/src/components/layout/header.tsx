'use client';

import React from 'react';
import { Bell, Building2, LogOut, Menu, User } from 'lucide-react';
import { useAuth } from '@/components/auth/auth-provider';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';

interface HeaderProps {
  onOpenMenu: () => void;
}

export function Header({ onOpenMenu }: HeaderProps) {
  const { user, logout } = useAuth();

  return (
    <header className="flex h-16 items-center justify-between border-b border-border bg-card px-4 sm:px-6">
      <div className="flex items-center gap-3">
        <Button
          variant="ghost"
          size="icon"
          className="lg:hidden"
          onClick={onOpenMenu}
          aria-label="Open navigation"
        >
          <Menu className="h-5 w-5" />
        </Button>
        <div className="flex items-center gap-2 rounded-lg border border-border bg-background px-3 py-1.5 text-sm">
          <Building2 className="h-4 w-4 text-primary" />
          <span className="font-medium">
            {user?.propertyIds.length ? `${user.propertyIds.length} Property` : 'Platform Console'}
          </span>
          {user && (
            <Badge variant="success" className="hidden sm:inline-flex">
              {user.role}
            </Badge>
          )}
        </div>
      </div>

      <div className="flex items-center gap-3">
        <Button variant="ghost" size="icon" aria-label="Notifications">
          <Bell className="h-4 w-4 text-muted-foreground" />
        </Button>
        <div className="flex items-center gap-2.5 border-l border-border pl-3">
          <div className="flex h-8 w-8 items-center justify-center rounded-full bg-primary text-primary-foreground">
            <User className="h-4 w-4" />
          </div>
          <div className="hidden text-left sm:block">
            <p className="text-sm font-medium leading-none">{user?.fullName ?? 'Guest'}</p>
            <p className="mt-0.5 text-xs text-muted-foreground">{user?.email ?? ''}</p>
          </div>
          {user && (
            <Button
              variant="ghost"
              size="icon"
              onClick={() => void logout()}
              aria-label="Sign out"
              title="Sign out"
            >
              <LogOut className="h-4 w-4 text-muted-foreground" />
            </Button>
          )}
        </div>
      </div>
    </header>
  );
}
