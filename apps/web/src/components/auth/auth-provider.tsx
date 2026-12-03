'use client';

import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { AuthResponse, AuthSessionUser, hasAllPermissions, Permission } from '@mint/shared';
import { apiFetch, refreshSession, setAccessToken } from '@/lib/api-client';

interface RegisterHotelPayload {
  tenantName: string;
  fullName: string;
  email: string;
  password: string;
  propertyName: string;
  propertyType: string;
  timezone: string;
  currency: string;
  countryCode: string;
  city: string;
}

interface AuthContextValue {
  user: AuthSessionUser | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<void>;
  registerHotel: (payload: RegisterHotelPayload) => Promise<void>;
  logout: () => Promise<void>;
  hasPermission: (permission: Permission) => boolean;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

const PUBLIC_PATHS = ['/login', '/register'];

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AuthSessionUser | null>(null);
  const [loading, setLoading] = useState(true);
  const pathname = usePathname();
  const router = useRouter();

  const isPublicRoute = PUBLIC_PATHS.includes(pathname);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const refreshed = await refreshSession();
        if (active) {
          setUser(refreshed ? refreshed.user : null);
        }
      } catch {
        if (active) {
          setUser(null);
        }
      } finally {
        if (active) {
          setLoading(false);
        }
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!loading && !user && !isPublicRoute) {
      router.replace('/login');
    }
  }, [loading, user, isPublicRoute, router]);

  const login = useCallback(
    async (email: string, password: string) => {
      const data = await apiFetch<AuthResponse>(
        '/auth/login',
        {
          method: 'POST',
          body: JSON.stringify({ email, password }),
        },
        false,
      );
      setAccessToken(data.accessToken);
      setUser(data.user);
      router.replace('/');
    },
    [router],
  );

  const registerHotel = useCallback(
    async (payload: RegisterHotelPayload) => {
      const data = await apiFetch<AuthResponse>(
        '/auth/register-hotel',
        {
          method: 'POST',
          body: JSON.stringify(payload),
        },
        false,
      );
      setAccessToken(data.accessToken);
      setUser(data.user);
      router.replace('/');
    },
    [router],
  );

  const logout = useCallback(async () => {
    try {
      await apiFetch('/auth/logout', { method: 'POST', body: JSON.stringify({}) }, false);
    } finally {
      setAccessToken(null);
      setUser(null);
      router.replace('/login');
    }
  }, [router]);

  const hasPermission = useCallback(
    (permission: Permission) => {
      if (!user) return false;
      return hasAllPermissions(user.role, [permission]);
    },
    [user],
  );

  return (
    <AuthContext.Provider value={{ user, loading, login, registerHotel, logout, hasPermission }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within AuthProvider');
  }
  return ctx;
}

