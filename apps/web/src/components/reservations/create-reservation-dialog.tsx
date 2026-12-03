'use client';

import React, { useRef, useState } from 'react';
import { RatePlanSummary, ReservationDetail, RoomTypeSummary } from '@mint/shared';
import { Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { apiFetch } from '@/lib/api-client';

interface CreateReservationDialogProps {
  propertyId: string;
  roomTypes: RoomTypeSummary[];
  ratePlans: RatePlanSummary[];
  onCreated: (created: ReservationDetail) => void;
  onCancel: () => void;
}

interface RoomLine {
  roomTypeId: string;
  ratePlanId: string;
  quantity: number;
  adults: number;
  children: number;
}

export function CreateReservationDialog({
  propertyId,
  roomTypes,
  ratePlans,
  onCreated,
  onCancel,
}: CreateReservationDialogProps) {
  const [checkInDate, setCheckInDate] = useState('');
  const [checkOutDate, setCheckOutDate] = useState('');
  const [guestName, setGuestName] = useState('');
  const [guestEmail, setGuestEmail] = useState('');
  const [guestPhone, setGuestPhone] = useState('');
  const [specialRequests, setSpecialRequests] = useState('');
  const [rooms, setRooms] = useState<RoomLine[]>([
    {
      roomTypeId: roomTypes[0]?.id ?? '',
      ratePlanId: '',
      quantity: 1,
      adults: 2,
      children: 0,
    },
  ]);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const idempotencyKeyRef = useRef<string | null>(null);

  function invalidateIdempotencyKey() {
    idempotencyKeyRef.current = null;
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);

    if (!idempotencyKeyRef.current) {
      idempotencyKeyRef.current = crypto.randomUUID();
    }

    try {
      const created = await apiFetch<ReservationDetail>(
        `/properties/${propertyId}/reservations`,
        {
          method: 'POST',
          headers: { 'idempotency-key': idempotencyKeyRef.current },
          body: JSON.stringify({
            checkInDate,
            checkOutDate,
            guestName,
            guestEmail: guestEmail.trim() || undefined,
            guestPhone: guestPhone.trim() || undefined,
            specialRequests: specialRequests.trim() || undefined,
            rooms: rooms.map((r) => ({
              roomTypeId: r.roomTypeId,
              ratePlanId: r.ratePlanId || undefined,
              quantity: Number(r.quantity),
              adults: Number(r.adults),
              children: Number(r.children),
            })),
          }),
        },
      );
      idempotencyKeyRef.current = null;
      onCreated(created);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create reservation');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>New Direct Reservation</CardTitle>
        <CardDescription>
          Pricing and inventory availability are validated authoritatively by the backend.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={handleSubmit} className="space-y-4">
          {error && (
            <div
              role="alert"
              className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700"
            >
              {error}
            </div>
          )}

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <label htmlFor="create-checkin" className="text-xs font-medium">
                Check-in Date
              </label>
              <input
                id="create-checkin"
                type="date"
                required
                value={checkInDate}
                onChange={(e) => {
                  invalidateIdempotencyKey();
                  setCheckInDate(e.target.value);
                }}
                className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="create-checkout" className="text-xs font-medium">
                Check-out Date
              </label>
              <input
                id="create-checkout"
                type="date"
                required
                value={checkOutDate}
                onChange={(e) => {
                  invalidateIdempotencyKey();
                  setCheckOutDate(e.target.value);
                }}
                className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="create-guest-name" className="text-xs font-medium">
                Guest Name
              </label>
              <input
                id="create-guest-name"
                required
                minLength={2}
                value={guestName}
                onChange={(e) => {
                  invalidateIdempotencyKey();
                  setGuestName(e.target.value);
                }}
                className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="create-guest-email" className="text-xs font-medium">
                Guest Email (optional)
              </label>
              <input
                id="create-guest-email"
                type="email"
                value={guestEmail}
                onChange={(e) => {
                  invalidateIdempotencyKey();
                  setGuestEmail(e.target.value);
                }}
                className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="create-guest-phone" className="text-xs font-medium">
                Guest Phone (optional)
              </label>
              <input
                id="create-guest-phone"
                value={guestPhone}
                onChange={(e) => {
                  invalidateIdempotencyKey();
                  setGuestPhone(e.target.value);
                }}
                className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="create-requests" className="text-xs font-medium">
                Special Requests (optional)
              </label>
              <input
                id="create-requests"
                value={specialRequests}
                onChange={(e) => {
                  invalidateIdempotencyKey();
                  setSpecialRequests(e.target.value);
                }}
                className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
              />
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium uppercase text-muted-foreground">
                Room Allocations
              </span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  invalidateIdempotencyKey();
                  setRooms((prev) => [
                    ...prev,
                    {
                      roomTypeId: roomTypes[0]?.id ?? '',
                      ratePlanId: '',
                      quantity: 1,
                      adults: 2,
                      children: 0,
                    },
                  ]);
                }}
              >
                <Plus className="mr-1 h-3 w-3" />
                Add Room
              </Button>
            </div>

            {rooms.map((line, idx) => (
              <div
                key={idx}
                className="grid gap-2 rounded-md border border-border bg-background p-3 sm:grid-cols-6"
              >
                <select
                  aria-label={`Room Type ${idx + 1}`}
                  value={line.roomTypeId}
                  onChange={(e) => {
                    invalidateIdempotencyKey();
                    const next = [...rooms];
                    next[idx] = { ...line, roomTypeId: e.target.value };
                    setRooms(next);
                  }}
                  className="rounded-md border border-input bg-card px-2 py-1.5 text-sm sm:col-span-2"
                >
                  {roomTypes.map((rt) => (
                    <option key={rt.id} value={rt.id}>
                      {rt.code} — {rt.name}
                    </option>
                  ))}
                </select>
                <select
                  aria-label={`Rate Plan ${idx + 1}`}
                  value={line.ratePlanId}
                  onChange={(e) => {
                    invalidateIdempotencyKey();
                    const next = [...rooms];
                    next[idx] = { ...line, ratePlanId: e.target.value };
                    setRooms(next);
                  }}
                  className="rounded-md border border-input bg-card px-2 py-1.5 text-sm"
                >
                  <option value="">Default Base Rate</option>
                  {ratePlans.map((rp) => (
                    <option key={rp.id} value={rp.id}>
                      {rp.code}
                    </option>
                  ))}
                </select>
                <input
                  aria-label={`Quantity ${idx + 1}`}
                  type="number"
                  min={1}
                  value={line.quantity}
                  onChange={(e) => {
                    invalidateIdempotencyKey();
                    const next = [...rooms];
                    next[idx] = { ...line, quantity: Number(e.target.value) };
                    setRooms(next);
                  }}
                  className="rounded-md border border-input bg-card px-2 py-1.5 text-sm"
                />
                <input
                  aria-label={`Adults ${idx + 1}`}
                  type="number"
                  min={1}
                  value={line.adults}
                  onChange={(e) => {
                    invalidateIdempotencyKey();
                    const next = [...rooms];
                    next[idx] = { ...line, adults: Number(e.target.value) };
                    setRooms(next);
                  }}
                  className="rounded-md border border-input bg-card px-2 py-1.5 text-sm"
                />
                <div className="flex items-center gap-1">
                  <input
                    aria-label={`Children ${idx + 1}`}
                    type="number"
                    min={0}
                    value={line.children}
                    onChange={(e) => {
                      invalidateIdempotencyKey();
                      const next = [...rooms];
                      next[idx] = { ...line, children: Number(e.target.value) };
                      setRooms(next);
                    }}
                    className="w-full rounded-md border border-input bg-card px-2 py-1.5 text-sm"
                  />
                  {rooms.length > 1 && (
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      aria-label={`Remove room ${idx + 1}`}
                      onClick={() => {
                        invalidateIdempotencyKey();
                        setRooms((prev) => prev.filter((_, i) => i !== idx));
                      }}
                    >
                      <Trash2 className="h-4 w-4 text-muted-foreground" />
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </div>

          <div className="flex gap-2">
            <Button type="submit" disabled={submitting}>
              {submitting ? 'Confirming...' : 'Confirm Reservation'}
            </Button>
            <Button type="button" variant="outline" onClick={onCancel} disabled={submitting}>
              Cancel
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

