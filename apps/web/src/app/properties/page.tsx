'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { PaginatedResponse, Permission, PropertySummary, PropertyType } from '@mint/shared';
import { Building2, Plus, Search } from 'lucide-react';
import { useAuth } from '@/components/auth/auth-provider';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { apiFetch } from '@/lib/api-client';

export default function PropertiesPage() {
  const { hasPermission } = useAuth();
  const [data, setData] = useState<PaginatedResponse<PropertySummary> | null>(null);
  const [search, setSearch] = useState('');
  const [propertyType, setPropertyType] = useState('');
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadProperties = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ page: String(page), limit: '10' });
      if (search.trim()) params.set('search', search.trim());
      if (propertyType) params.set('propertyType', propertyType);
      const res = await apiFetch<PaginatedResponse<PropertySummary>>(
        `/properties?${params.toString()}`,
      );
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load properties');
    } finally {
      setLoading(false);
    }
  }, [page, search, propertyType]);

  useEffect(() => {
    void loadProperties();
  }, [loadProperties]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Properties</h1>
          <p className="text-sm text-muted-foreground">
            Manage your hotels, resorts, and room categories within your tenant workspace.
          </p>
        </div>
        {hasPermission(Permission.PROPERTIES_WRITE) && (
          <Button asChild>
            <Link href="/properties/new">
              <Plus className="mr-2 h-4 w-4" />
              Add Property
            </Link>
          </Button>
        )}
      </div>

      <Card>
        <CardContent className="flex flex-col gap-3 pt-5 sm:flex-row sm:items-center">
          <div className="relative flex-1">
            <Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
            <input
              value={search}
              onChange={(e) => {
                setPage(1);
                setSearch(e.target.value);
              }}
              placeholder="Search by property name or city..."
              className="w-full rounded-md border border-input bg-background py-2 pl-9 pr-3 text-sm"
            />
          </div>
          <select
            value={propertyType}
            onChange={(e) => {
              setPage(1);
              setPropertyType(e.target.value);
            }}
            className="rounded-md border border-input bg-background px-3 py-2 text-sm"
          >
            <option value="">All Property Types</option>
            {Object.values(PropertyType).map((pt) => (
              <option key={pt} value={pt}>
                {pt}
              </option>
            ))}
          </select>
        </CardContent>
      </Card>

      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700">
          {error}
        </div>
      )}

      {loading ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {[1, 2, 3].map((i) => (
            <Card key={i} className="h-36 animate-pulse bg-muted/40" />
          ))}
        </div>
      ) : data && data.items.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center justify-center py-12 text-center">
            <Building2 className="h-10 w-10 text-muted-foreground" />
            <h3 className="mt-3 text-base font-medium">No properties found</h3>
            <p className="mt-1 text-sm text-muted-foreground">
              Add your first property to configure room types and distribution.
            </p>
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {data?.items.map((prop) => (
            <Link key={prop.id} href={`/properties/${prop.id}`}>
              <Card className="h-full transition-shadow hover:shadow-md">
                <CardHeader className="pb-3">
                  <div className="flex items-start justify-between gap-2">
                    <CardTitle className="text-base">{prop.name}</CardTitle>
                    <Badge variant={prop.isActive ? 'success' : 'secondary'}>
                      {prop.isActive ? 'Active' : 'Inactive'}
                    </Badge>
                  </div>
                  <CardDescription>
                    {prop.city}, {prop.countryCode} · {prop.propertyType}
                  </CardDescription>
                </CardHeader>
                <CardContent className="text-xs text-muted-foreground">
                  <p>
                    Currency: <span className="font-medium text-foreground">{prop.currency}</span> ·
                    Timezone: <span className="font-medium text-foreground">{prop.timezone}</span>
                  </p>
                </CardContent>
              </Card>
            </Link>
          ))}
        </div>
      )}

      {data && data.total > data.limit && (
        <div className="flex items-center justify-between">
          <p className="text-sm text-muted-foreground">
            Page {data.page} of {Math.ceil(data.total / data.limit)} ({data.total} properties)
          </p>
          <div className="flex gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={page <= 1}
              onClick={() => setPage((p) => p - 1)}
            >
              Previous
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={page * data.limit >= data.total}
              onClick={() => setPage((p) => p + 1)}
            >
              Next
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

