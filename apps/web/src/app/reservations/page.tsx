'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  PaginatedResponse,
  Permission,
  PropertySummary,
  RatePlanSummary,
  ReservationSource,
  ReservationStatus,
  ReservationSummary,
  RoomTypeSummary,
} from '@mint/shared';
import { Hotel, Plus, RefreshCw, Search } from 'lucide-react';
import { useAuth } from '@/components/auth/auth-provider';
import { CreateReservationDialog } from '@/components/reservations/create-reservation-dialog';
import {
  ReservationDetailPanel,
  ReservationDetailWithHistory,
} from '@/components/reservations/reservation-detail-panel';
import {
  ReservationSourceBadge,
  ReservationStatusBadge,
} from '@/components/reservations/reservation-status-badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { apiFetch } from '@/lib/api-client';

export default function ReservationsPage() {
  const { hasPermission } = useAuth();
  const canRead = hasPermission(Permission.RESERVATIONS_READ);
  const canWrite = hasPermission(Permission.RESERVATIONS_WRITE);

  const [properties, setProperties] = useState<PropertySummary[]>([]);
  const [selectedPropertyId, setSelectedPropertyId] = useState('');
  const [roomTypes, setRoomTypes] = useState<RoomTypeSummary[]>([]);
  const [ratePlans, setRatePlans] = useState<RatePlanSummary[]>([]);

  const [list, setList] = useState<PaginatedResponse<ReservationSummary> | null>(null);
  const [selectedDetail, setSelectedDetail] = useState<ReservationDetailWithHistory | null>(null);
  const [showCreate, setShowCreate] = useState(false);

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [sourceFilter, setSourceFilter] = useState('');
  const [checkInFrom, setCheckInFrom] = useState('');
  const [checkInTo, setCheckInTo] = useState('');
  const [checkOutFrom, setCheckOutFrom] = useState('');
  const [sortBy, setSortBy] = useState('bookedAt');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('desc');
  const [page, setPage] = useState(1);

  const [loading, setLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      try {
        const res = await apiFetch<PaginatedResponse<PropertySummary>>('/properties?limit=50');
        setProperties(res.items);
        if (res.items.length > 0) {
          setSelectedPropertyId(res.items[0].id);
        } else {
          setLoading(false);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to load properties');
        setLoading(false);
      }
    })();
  }, []);

  useEffect(() => {
    if (!selectedPropertyId) return;
    (async () => {
      try {
        const [rtRes, rpRes] = await Promise.all([
          apiFetch<PaginatedResponse<RoomTypeSummary>>(
            `/properties/${selectedPropertyId}/room-types?limit=50`,
          ),
          apiFetch<RatePlanSummary[]>(`/properties/${selectedPropertyId}/rate-plans`),
        ]);
        setRoomTypes(rtRes.items);
        setRatePlans(rpRes);
      } catch {
        // Non-blocking for list display
      }
    })();
  }, [selectedPropertyId]);

  const loadReservations = useCallback(async () => {
    if (!selectedPropertyId || !canRead) return;
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({
        page: String(page),
        limit: '10',
        sortBy,
        sortOrder,
      });
      if (search.trim()) params.set('search', search.trim());
      if (statusFilter) params.set('status', statusFilter);
      if (sourceFilter) params.set('source', sourceFilter);
      if (checkInFrom) params.set('checkInFrom', checkInFrom);
      if (checkInTo) params.set('checkInTo', checkInTo);
      if (checkOutFrom) params.set('checkOutFrom', checkOutFrom);

      const res = await apiFetch<PaginatedResponse<ReservationSummary>>(
        `/properties/${selectedPropertyId}/reservations?${params.toString()}`,
      );
      setList(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load reservations');
    } finally {
      setLoading(false);
    }
  }, [
    selectedPropertyId,
    canRead,
    page,
    search,
    statusFilter,
    sourceFilter,
    checkInFrom,
    checkInTo,
    checkOutFrom,
    sortBy,
    sortOrder,
  ]);

  useEffect(() => {
    void loadReservations();
  }, [loadReservations]);

  const loadDetail = useCallback(
    async (reservationId: string) => {
      if (!selectedPropertyId) return;
      setDetailLoading(true);
      try {
        const detail = await apiFetch<ReservationDetailWithHistory>(
          `/properties/${selectedPropertyId}/reservations/${reservationId}`,
        );
        setSelectedDetail(detail);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to load reservation detail');
      } finally {
        setDetailLoading(false);
      }
    },
    [selectedPropertyId],
  );

  if (!canRead) {
    return (
      <Card>
        <CardContent className="py-10 text-center text-sm text-muted-foreground">
          You do not have permission to view reservations.
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Reservations</h1>
          <p className="text-sm text-muted-foreground">
            Search, inspect, modify, and cancel property bookings with atomic inventory sync.
          </p>
        </div>
        {canWrite && selectedPropertyId && roomTypes.length > 0 && (
          <Button size="sm" onClick={() => setShowCreate((v) => !v)}>
            <Plus className="mr-1.5 h-4 w-4" />
            New Reservation
          </Button>
        )}
      </div>

      {showCreate && canWrite && selectedPropertyId && (
        <CreateReservationDialog
          propertyId={selectedPropertyId}
          roomTypes={roomTypes}
          ratePlans={ratePlans}
          onCancel={() => setShowCreate(false)}
          onCreated={(created) => {
            setShowCreate(false);
            void loadReservations();
            void loadDetail(created.id);
          }}
        />
      )}

      <Card>
        <CardContent className="grid gap-3 pt-5 sm:grid-cols-2 lg:grid-cols-4">
          <div className="space-y-1">
            <label htmlFor="res-property" className="text-xs font-medium">
              Property
            </label>
            <select
              id="res-property"
              value={selectedPropertyId}
              onChange={(e) => {
                setPage(1);
                setSelectedDetail(null);
                setSelectedPropertyId(e.target.value);
              }}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
            >
              {properties.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.currency})
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1">
            <label htmlFor="res-search" className="text-xs font-medium">
              Search Code or Guest
            </label>
            <div className="relative">
              <Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
              <input
                id="res-search"
                value={search}
                onChange={(e) => {
                  setPage(1);
                  setSearch(e.target.value);
                }}
                placeholder="MINT-... or guest name"
                className="w-full rounded-md border border-input bg-background py-2 pl-9 pr-3 text-sm"
              />
            </div>
          </div>

          <div className="space-y-1">
            <label htmlFor="res-status" className="text-xs font-medium">
              Status
            </label>
            <select
              id="res-status"
              value={statusFilter}
              onChange={(e) => {
                setPage(1);
                setStatusFilter(e.target.value);
              }}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
            >
              <option value="">All Statuses</option>
              {Object.values(ReservationStatus).map((st) => (
                <option key={st} value={st}>
                  {st}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1">
            <label htmlFor="res-source" className="text-xs font-medium">
              Source Channel
            </label>
            <select
              id="res-source"
              value={sourceFilter}
              onChange={(e) => {
                setPage(1);
                setSourceFilter(e.target.value);
              }}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
            >
              <option value="">All Sources</option>
              {Object.values(ReservationSource).map((src) => (
                <option key={src} value={src}>
                  {src}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1">
            <label htmlFor="res-checkin-from" className="text-xs font-medium">
              Check-in From
            </label>
            <input
              id="res-checkin-from"
              type="date"
              value={checkInFrom}
              onChange={(e) => {
                setPage(1);
                setCheckInFrom(e.target.value);
              }}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
            />
          </div>

          <div className="space-y-1">
            <label htmlFor="res-checkin-to" className="text-xs font-medium">
              Check-in To
            </label>
            <input
              id="res-checkin-to"
              type="date"
              value={checkInTo}
              onChange={(e) => {
                setPage(1);
                setCheckInTo(e.target.value);
              }}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
            />
          </div>

          <div className="space-y-1">
            <label htmlFor="res-checkout-from" className="text-xs font-medium">
              Check-out From
            </label>
            <input
              id="res-checkout-from"
              type="date"
              value={checkOutFrom}
              onChange={(e) => {
                setPage(1);
                setCheckOutFrom(e.target.value);
              }}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
            />
          </div>

          <div className="space-y-1">
            <label htmlFor="res-sort" className="text-xs font-medium">
              Sort By
            </label>
            <div className="flex gap-1.5">
              <select
                id="res-sort"
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value)}
                className="w-full rounded-md border border-input bg-background px-2 py-2 text-sm"
              >
                <option value="bookedAt">Booked Date</option>
                <option value="checkInDate">Check-in Date</option>
                <option value="checkOutDate">Check-out Date</option>
                <option value="totalAmount">Total Amount</option>
              </select>
              <select
                aria-label="Sort Order"
                value={sortOrder}
                onChange={(e) => setSortOrder(e.target.value as 'asc' | 'desc')}
                className="rounded-md border border-input bg-background px-2 py-2 text-sm"
              >
                <option value="desc">Desc</option>
                <option value="asc">Asc</option>
              </select>
            </div>
          </div>
        </CardContent>
      </Card>

      {error && (
        <div
          role="alert"
          className="flex items-center justify-between rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700"
        >
          <span>{error}</span>
          <Button size="sm" variant="outline" onClick={() => void loadReservations()}>
            <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
            Retry
          </Button>
        </div>
      )}

      {selectedDetail && (
        <ReservationDetailPanel
          propertyId={selectedPropertyId}
          reservation={selectedDetail}
          roomTypes={roomTypes}
          ratePlans={ratePlans}
          onClose={() => setSelectedDetail(null)}
          onUpdated={async () => {
            await Promise.all([loadReservations(), loadDetail(selectedDetail.id)]);
          }}
        />
      )}

      {detailLoading && (
        <Card className="h-32 animate-pulse bg-muted/40" />
      )}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Bookings</CardTitle>
        </CardHeader>
        <CardContent>
          {loading ? (
            <div className="space-y-2" aria-label="Loading reservations">
              {[1, 2, 3].map((i) => (
                <div key={i} className="h-12 animate-pulse rounded-md bg-muted/50" />
              ))}
            </div>
          ) : list && list.items.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-10 text-center">
              <Hotel className="h-10 w-10 text-muted-foreground" />
              <p className="mt-2 font-medium">No reservations found</p>
              <p className="mt-1 text-xs text-muted-foreground">
                Adjust your filters or create a new direct reservation.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-border text-xs uppercase text-muted-foreground">
                  <tr>
                    <th className="py-2 pr-4">Code</th>
                    <th className="py-2 pr-4">Guest</th>
                    <th className="py-2 pr-4">Stay Dates</th>
                    <th className="py-2 pr-4">Source</th>
                    <th className="py-2 pr-4">Status</th>
                    <th className="py-2 pr-4">Total</th>
                    <th className="py-2 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {list?.items.map((res) => (
                    <tr key={res.id} className="hover:bg-muted/20">
                      <td className="py-2.5 pr-4 font-medium">{res.reservationCode}</td>
                      <td className="py-2.5 pr-4">{res.guestName}</td>
                      <td className="py-2.5 pr-4 text-xs text-muted-foreground">
                        {res.checkInDate} → {res.checkOutDate} ({res.nights}n)
                      </td>
                      <td className="py-2.5 pr-4">
                        <ReservationSourceBadge source={res.source} />
                      </td>
                      <td className="py-2.5 pr-4">
                        <ReservationStatusBadge status={res.status} />
                      </td>
                      <td className="py-2.5 pr-4 font-semibold text-primary">
                        {res.currency} {res.totalAmount.toFixed(2)}
                      </td>
                      <td className="flex justify-end gap-2 py-2 text-right">
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => void loadDetail(res.id)}
                        >
                          Inspect
                        </Button>
                        <Button size="sm" variant="ghost" asChild>
                          <Link href={`/reservations/${res.id}?propertyId=${selectedPropertyId}`}>
                            Page
                          </Link>
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {list && list.total > list.limit && (
            <div className="mt-4 flex items-center justify-between border-t border-border pt-4">
              <p className="text-xs text-muted-foreground">
                Page {list.page} of {Math.ceil(list.total / list.limit)} ({list.total} reservations)
              </p>
              <div className="flex gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => p - 1)}
                >
                  Previous
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={page * list.limit >= list.total}
                  onClick={() => setPage((p) => p + 1)}
                >
                  Next
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

