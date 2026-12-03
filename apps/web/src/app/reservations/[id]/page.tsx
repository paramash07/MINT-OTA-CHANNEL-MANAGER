'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams, useSearchParams } from 'next/navigation';
import { PaginatedResponse, RatePlanSummary, RoomTypeSummary } from '@mint/shared';
import {
  ReservationDetailPanel,
  ReservationDetailWithHistory,
} from '@/components/reservations/reservation-detail-panel';
import { Button } from '@/components/ui/button';
import { apiFetch } from '@/lib/api-client';

export default function ReservationDetailPage() {
  const { id } = useParams<{ id: string }>();
  const searchParams = useSearchParams();
  const propertyId = searchParams.get('propertyId') ?? '';

  const [reservation, setReservation] = useState<ReservationDetailWithHistory | null>(null);
  const [roomTypes, setRoomTypes] = useState<RoomTypeSummary[]>([]);
  const [ratePlans, setRatePlans] = useState<RatePlanSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    if (!propertyId) {
      setError('Missing propertyId query parameter');
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [detail, rtRes, rpRes] = await Promise.all([
        apiFetch<ReservationDetailWithHistory>(`/properties/${propertyId}/reservations/${id}`),
        apiFetch<PaginatedResponse<RoomTypeSummary>>(
          `/properties/${propertyId}/room-types?limit=50`,
        ),
        apiFetch<RatePlanSummary[]>(`/properties/${propertyId}/rate-plans`),
      ]);
      setReservation(detail);
      setRoomTypes(rtRes.items);
      setRatePlans(rpRes);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load reservation');
    } finally {
      setLoading(false);
    }
  }, [id, propertyId]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">Reservation Detail</h1>
        <Button size="sm" variant="outline" asChild>
          <Link href="/reservations">Back to Reservations</Link>
        </Button>
      </div>

      {loading && <div className="p-6 text-sm text-muted-foreground">Loading reservation...</div>}
      {error && (
        <div role="alert" className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700">
          {error}
        </div>
      )}
      {reservation && (
        <ReservationDetailPanel
          propertyId={propertyId}
          reservation={reservation}
          roomTypes={roomTypes}
          ratePlans={ratePlans}
          onUpdated={loadData}
        />
      )}
    </div>
  );
}

