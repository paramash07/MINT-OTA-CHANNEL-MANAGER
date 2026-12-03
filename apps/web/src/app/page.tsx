'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import {
  OtaChannel,
  PaginatedResponse,
  PropertySummary,
  TenantSubscriptionSummary,
  UserRole,
} from '@mint/shared';
import { CheckSquare, CreditCard, Globe, Hotel, Plus } from 'lucide-react';
import { useAuth } from '@/components/auth/auth-provider';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { apiFetch } from '@/lib/api-client';

export default function DashboardPage() {
  const { user } = useAuth();
  const [properties, setProperties] = useState<PropertySummary[]>([]);
  const [subscription, setSubscription] = useState<TenantSubscriptionSummary | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!user || user.role === UserRole.MINT_MASTER_ADMIN) {
      setLoading(false);
      return;
    }

    (async () => {
      try {
        const [propsRes, subRes] = await Promise.allSettled([
          apiFetch<PaginatedResponse<PropertySummary>>('/properties?limit=5'),
          apiFetch<TenantSubscriptionSummary>('/subscription'),
        ]);
        if (propsRes.status === 'fulfilled') setProperties(propsRes.value.items);
        if (subRes.status === 'fulfilled') setSubscription(subRes.value);
      } finally {
        setLoading(false);
      }
    })();
  }, [user]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">
            Channel Manager Overview
          </h1>
          <p className="text-sm text-muted-foreground">
            Welcome back, {user?.fullName}. Manage your properties, room types, and subscription.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Badge variant="outline">Phase 4: Properties &amp; Rooms</Badge>
          <Button size="sm" asChild>
            <Link href="/properties/new">
              <Plus className="mr-1.5 h-4 w-4" />
              Add Property
            </Link>
          </Button>
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">
              Active Properties
            </CardTitle>
            <Hotel className="h-4 w-4 text-primary" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">
              {loading ? '...' : subscription?.usage.propertiesCount ?? properties.length}
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              <Link href="/properties" className="text-primary hover:underline">
                View all properties
              </Link>
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">
              Room Types
            </CardTitle>
            <CheckSquare className="h-4 w-4 text-primary" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">
              {loading ? '...' : subscription?.usage.roomTypesCount ?? 0}
            </div>
            <p className="mt-1 text-xs text-muted-foreground">Configured across properties</p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">
              Subscription Plan
            </CardTitle>
            <CreditCard className="h-4 w-4 text-primary" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">
              {subscription ? `${subscription.plan.name}` : 'N/A'}
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              {subscription ? `${subscription.status}` : 'Platform account'}
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">
              Target OTA Channels
            </CardTitle>
            <Globe className="h-4 w-4 text-primary" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{Object.keys(OtaChannel).length}</div>
            <p className="mt-1 text-xs text-muted-foreground">Connectivity in Phase 8</p>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Your Properties</CardTitle>
          <CardDescription>Click a property to manage details and room types.</CardDescription>
        </CardHeader>
        <CardContent>
          {loading ? (
            <p className="text-sm text-muted-foreground">Loading properties...</p>
          ) : properties.length === 0 ? (
            <p className="text-sm text-muted-foreground">No properties found.</p>
          ) : (
            <div className="divide-y divide-border">
              {properties.map((prop) => (
                <Link
                  key={prop.id}
                  href={`/properties/${prop.id}`}
                  className="flex items-center justify-between py-3 hover:bg-muted/30"
                >
                  <div>
                    <p className="text-sm font-medium">{prop.name}</p>
                    <p className="text-xs text-muted-foreground">
                      {prop.city}, {prop.countryCode} · {prop.propertyType}
                    </p>
                  </div>
                  <Badge variant={prop.isActive ? 'success' : 'secondary'}>
                    {prop.isActive ? 'Active' : 'Inactive'}
                  </Badge>
                </Link>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
