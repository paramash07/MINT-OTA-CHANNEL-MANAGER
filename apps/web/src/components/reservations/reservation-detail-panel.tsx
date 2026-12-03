'use client';

import React, { useEffect, useRef, useState } from 'react';
import {
  Permission,
  RatePlanSummary,
  ReservationDetail,
  ReservationStatus,
  RoomTypeSummary,
} from '@mint/shared';
import { AlertTriangle, Calendar, Edit3, History, XCircle } from 'lucide-react';
import { useAuth } from '@/components/auth/auth-provider';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { apiFetch } from '@/lib/api-client';
import {
  ReservationSourceBadge,
  ReservationStatusBadge,
} from './reservation-status-badge';

export interface ReservationAuditEntry {
  id: string;
  action: string;
  actorUserId: string | null;
  createdAt: string;
  metadataJson?: Record<string, unknown> | null;
}

export type ReservationDetailWithHistory = ReservationDetail & {
  history?: ReservationAuditEntry[];
};

interface ReservationDetailPanelProps {
  propertyId: string;
  reservation: ReservationDetailWithHistory;
  roomTypes: RoomTypeSummary[];
  ratePlans: RatePlanSummary[];
  onUpdated: () => Promise<void>;
  onClose?: () => void;
}

export function ReservationDetailPanel({
  propertyId,
  reservation,
  roomTypes,
  ratePlans,
  onUpdated,
  onClose,
}: ReservationDetailPanelProps) {
  const { hasPermission } = useAuth();
  const canWrite = hasPermission(Permission.RESERVATIONS_WRITE);
  const isCancelled = reservation.status === ReservationStatus.CANCELLED;

  const [editing, setEditing] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const [editForm, setEditForm] = useState({
    checkInDate: reservation.checkInDate,
    checkOutDate: reservation.checkOutDate,
    guestName: reservation.guestName,
    guestEmail: reservation.guestEmail ?? '',
    guestPhone: reservation.guestPhone ?? '',
    specialRequests: reservation.specialRequests ?? '',
    rooms: reservation.rooms.map((r) => ({
      roomTypeId: r.roomTypeId,
      ratePlanId: r.ratePlanId ?? '',
      quantity: r.quantity,
      adults: r.adults,
      children: r.children,
    })),
  });

  const [cancellationReason, setCancellationReason] = useState('');

  const modifyIdemKeyRef = useRef<string | null>(null);
  const cancelIdemKeyRef = useRef<string | null>(null);

  useEffect(() => {
    setEditForm({
      checkInDate: reservation.checkInDate,
      checkOutDate: reservation.checkOutDate,
      guestName: reservation.guestName,
      guestEmail: reservation.guestEmail ?? '',
      guestPhone: reservation.guestPhone ?? '',
      specialRequests: reservation.specialRequests ?? '',
      rooms: reservation.rooms.map((r) => ({
        roomTypeId: r.roomTypeId,
        ratePlanId: r.ratePlanId ?? '',
        quantity: r.quantity,
        adults: r.adults,
        children: r.children,
      })),
    });
    modifyIdemKeyRef.current = null;
    cancelIdemKeyRef.current = null;
  }, [reservation]);

  const roomTypeName = (id: string) => {
    const rt = roomTypes.find((r) => r.id === id);
    return rt ? `${rt.code} — ${rt.name}` : id;
  };

  const ratePlanName = (id: string | null) => {
    if (!id) return 'Default Base Rate';
    const rp = ratePlans.find((p) => p.id === id);
    return rp ? `${rp.code} — ${rp.name}` : id;
  };

  async function handleModifySubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSuccess(null);
    setSubmitting(true);

    if (!modifyIdemKeyRef.current) {
      modifyIdemKeyRef.current = crypto.randomUUID();
    }

    try {
      await apiFetch<ReservationDetail>(
        `/properties/${propertyId}/reservations/${reservation.id}`,
        {
          method: 'PATCH',
          headers: { 'idempotency-key': modifyIdemKeyRef.current },
          body: JSON.stringify({
            expectedVersion: reservation.version,
            checkInDate: editForm.checkInDate,
            checkOutDate: editForm.checkOutDate,
            guestName: editForm.guestName,
            guestEmail: editForm.guestEmail.trim() || undefined,
            guestPhone: editForm.guestPhone.trim() || undefined,
            specialRequests: editForm.specialRequests.trim() || undefined,
            rooms: editForm.rooms.map((r) => ({
              roomTypeId: r.roomTypeId,
              ratePlanId: r.ratePlanId || undefined,
              quantity: Number(r.quantity),
              adults: Number(r.adults),
              children: Number(r.children),
            })),
          }),
        },
      );
      modifyIdemKeyRef.current = null;
      setEditing(false);
      setSuccess('Reservation updated successfully.');
      await onUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to modify reservation');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleConfirmCancel() {
    setError(null);
    setSuccess(null);
    setSubmitting(true);

    if (!cancelIdemKeyRef.current) {
      cancelIdemKeyRef.current = crypto.randomUUID();
    }

    try {
      await apiFetch<ReservationDetail>(
        `/properties/${propertyId}/reservations/${reservation.id}/cancel`,
        {
          method: 'POST',
          headers: { 'idempotency-key': cancelIdemKeyRef.current },
          body: JSON.stringify({
            expectedVersion: reservation.version,
            cancellationReason: cancellationReason.trim() || undefined,
          }),
        },
      );
      cancelIdemKeyRef.current = null;
      setCancelling(false);
      setSuccess('Reservation cancelled and inventory restored.');
      await onUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to cancel reservation');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Card>
      <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <CardTitle className="text-lg">{reservation.reservationCode}</CardTitle>
            <ReservationStatusBadge status={reservation.status} />
            <ReservationSourceBadge source={reservation.source} />
          </div>
          <CardDescription className="mt-1">
            {reservation.checkInDate} → {reservation.checkOutDate} ({reservation.nights} nights) ·
            Version {reservation.version}
          </CardDescription>
        </div>

        <div className="flex flex-wrap gap-2">
          {canWrite && !isCancelled && (
            <>
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setCancelling(false);
                  setEditing((v) => !v);
                }}
              >
                <Edit3 className="mr-1.5 h-3.5 w-3.5" />
                {editing ? 'Close Edit' : 'Modify'}
              </Button>
              <Button
                size="sm"
                variant="outline"
                className="border-red-200 text-red-700 hover:bg-red-50"
                onClick={() => {
                  setEditing(false);
                  setCancelling((v) => !v);
                }}
              >
                <XCircle className="mr-1.5 h-3.5 w-3.5" />
                Cancel Reservation
              </Button>
            </>
          )}
          {onClose && (
            <Button size="sm" variant="ghost" onClick={onClose}>
              Close
            </Button>
          )}
        </div>
      </CardHeader>

      <CardContent className="space-y-5">
        {error && (
          <div
            role="alert"
            className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700"
          >
            {error}
          </div>
        )}
        {success && (
          <div className="rounded-md border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">
            {success}
          </div>
        )}

        {cancelling && canWrite && !isCancelled && (
          <div
            role="dialog"
            aria-label="Cancel Reservation Confirmation"
            className="space-y-3 rounded-lg border border-red-200 bg-red-50/70 p-4"
          >
            <div className="flex items-start gap-2 text-red-800">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <div className="text-sm">
                <p className="font-semibold">
                  Confirm cancellation of {reservation.reservationCode}?
                </p>
                <p className="text-xs">
                  Guest: {reservation.guestName} · {reservation.checkInDate} to{' '}
                  {reservation.checkOutDate}. Reserved inventory will be restored atomically.
                </p>
              </div>
            </div>
            <div className="space-y-1">
              <label htmlFor="cancel-reason" className="text-xs font-medium text-red-900">
                Cancellation Reason (optional)
              </label>
              <input
                id="cancel-reason"
                value={cancellationReason}
                onChange={(e) => {
                  cancelIdemKeyRef.current = null;
                  setCancellationReason(e.target.value);
                }}
                placeholder="e.g. Guest requested cancellation"
                className="w-full rounded-md border border-red-200 bg-white px-3 py-1.5 text-sm"
              />
            </div>
            <div className="flex gap-2">
              <Button
                size="sm"
                className="bg-red-700 text-white hover:bg-red-800"
                disabled={submitting}
                onClick={() => void handleConfirmCancel()}
              >
                {submitting ? 'Cancelling...' : 'Confirm Cancellation'}
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={submitting}
                onClick={() => setCancelling(false)}
              >
                Keep Reservation
              </Button>
            </div>
          </div>
        )}

        {editing && canWrite && !isCancelled && (
          <form
            onSubmit={handleModifySubmit}
            className="space-y-3 rounded-lg border border-border bg-background p-4"
          >
            <div className="rounded-md border border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-900">
              Changing dates, room types, or quantities may affect price and availability. The
              backend calculates final totals authoritatively.
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <label htmlFor="edit-checkin" className="text-xs font-medium">
                  Check-in Date
                </label>
                <input
                  id="edit-checkin"
                  type="date"
                  required
                  value={editForm.checkInDate}
                  onChange={(e) => {
                    modifyIdemKeyRef.current = null;
                    setEditForm({ ...editForm, checkInDate: e.target.value });
                  }}
                  className="w-full rounded-md border border-input bg-card px-3 py-1.5 text-sm"
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="edit-checkout" className="text-xs font-medium">
                  Check-out Date
                </label>
                <input
                  id="edit-checkout"
                  type="date"
                  required
                  value={editForm.checkOutDate}
                  onChange={(e) => {
                    modifyIdemKeyRef.current = null;
                    setEditForm({ ...editForm, checkOutDate: e.target.value });
                  }}
                  className="w-full rounded-md border border-input bg-card px-3 py-1.5 text-sm"
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="edit-guest-name" className="text-xs font-medium">
                  Guest Name
                </label>
                <input
                  id="edit-guest-name"
                  required
                  minLength={2}
                  value={editForm.guestName}
                  onChange={(e) => {
                    modifyIdemKeyRef.current = null;
                    setEditForm({ ...editForm, guestName: e.target.value });
                  }}
                  className="w-full rounded-md border border-input bg-card px-3 py-1.5 text-sm"
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="edit-guest-email" className="text-xs font-medium">
                  Guest Email
                </label>
                <input
                  id="edit-guest-email"
                  type="email"
                  value={editForm.guestEmail}
                  onChange={(e) => {
                    modifyIdemKeyRef.current = null;
                    setEditForm({ ...editForm, guestEmail: e.target.value });
                  }}
                  className="w-full rounded-md border border-input bg-card px-3 py-1.5 text-sm"
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="edit-guest-phone" className="text-xs font-medium">
                  Guest Phone
                </label>
                <input
                  id="edit-guest-phone"
                  value={editForm.guestPhone}
                  onChange={(e) => {
                    modifyIdemKeyRef.current = null;
                    setEditForm({ ...editForm, guestPhone: e.target.value });
                  }}
                  className="w-full rounded-md border border-input bg-card px-3 py-1.5 text-sm"
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="edit-requests" className="text-xs font-medium">
                  Special Requests
                </label>
                <input
                  id="edit-requests"
                  value={editForm.specialRequests}
                  onChange={(e) => {
                    modifyIdemKeyRef.current = null;
                    setEditForm({ ...editForm, specialRequests: e.target.value });
                  }}
                  className="w-full rounded-md border border-input bg-card px-3 py-1.5 text-sm"
                />
              </div>
            </div>

            <div className="space-y-2">
              <p className="text-xs font-medium uppercase text-muted-foreground">Rooms</p>
              {editForm.rooms.map((rm, idx) => (
                <div key={idx} className="grid gap-2 sm:grid-cols-5">
                  <select
                    aria-label={`Edit Room Type ${idx + 1}`}
                    value={rm.roomTypeId}
                    onChange={(e) => {
                      modifyIdemKeyRef.current = null;
                      const next = [...editForm.rooms];
                      next[idx] = { ...rm, roomTypeId: e.target.value };
                      setEditForm({ ...editForm, rooms: next });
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
                    aria-label={`Edit Rate Plan ${idx + 1}`}
                    value={rm.ratePlanId}
                    onChange={(e) => {
                      modifyIdemKeyRef.current = null;
                      const next = [...editForm.rooms];
                      next[idx] = { ...rm, ratePlanId: e.target.value };
                      setEditForm({ ...editForm, rooms: next });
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
                    aria-label={`Edit Quantity ${idx + 1}`}
                    type="number"
                    min={1}
                    value={rm.quantity}
                    onChange={(e) => {
                      modifyIdemKeyRef.current = null;
                      const next = [...editForm.rooms];
                      next[idx] = { ...rm, quantity: Number(e.target.value) };
                      setEditForm({ ...editForm, rooms: next });
                    }}
                    className="rounded-md border border-input bg-card px-2 py-1.5 text-sm"
                  />
                  <input
                    aria-label={`Edit Adults ${idx + 1}`}
                    type="number"
                    min={1}
                    value={rm.adults}
                    onChange={(e) => {
                      modifyIdemKeyRef.current = null;
                      const next = [...editForm.rooms];
                      next[idx] = { ...rm, adults: Number(e.target.value) };
                      setEditForm({ ...editForm, rooms: next });
                    }}
                    className="rounded-md border border-input bg-card px-2 py-1.5 text-sm"
                  />
                </div>
              ))}
            </div>

            <div className="flex gap-2">
              <Button type="submit" size="sm" disabled={submitting}>
                {submitting ? 'Saving...' : 'Save Changes'}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={submitting}
                onClick={() => setEditing(false)}
              >
                Cancel
              </Button>
            </div>
          </form>
        )}

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="rounded-lg border border-border bg-background p-4 text-sm">
            <p className="text-xs font-medium uppercase text-muted-foreground">Guest Details</p>
            <p className="mt-1.5 font-medium">{reservation.guestName}</p>
            {reservation.guestEmail && (
              <p className="text-xs text-muted-foreground">{reservation.guestEmail}</p>
            )}
            {reservation.guestPhone && (
              <p className="text-xs text-muted-foreground">{reservation.guestPhone}</p>
            )}
            {reservation.specialRequests && (
              <p className="mt-2 text-xs text-muted-foreground">
                Notes: {reservation.specialRequests}
              </p>
            )}
          </div>

          <div className="rounded-lg border border-border bg-background p-4 text-sm">
            <p className="text-xs font-medium uppercase text-muted-foreground">Summary &amp; Total</p>
            <p className="mt-1.5 text-2xl font-bold text-primary">
              {reservation.currency} {reservation.totalAmount.toFixed(2)}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              Booked {new Date(reservation.bookedAt).toLocaleString()}
            </p>
            {isCancelled && (
              <p className="mt-1 text-xs text-red-700">
                Cancelled {reservation.cancelledAt ? new Date(reservation.cancelledAt).toLocaleString() : ''}
                {reservation.cancellationReason ? ` — ${reservation.cancellationReason}` : ''}
              </p>
            )}
          </div>
        </div>

        <div className="space-y-2">
          <p className="flex items-center gap-1.5 text-xs font-medium uppercase text-muted-foreground">
            <Calendar className="h-3.5 w-3.5" />
            Room Allocations &amp; Nightly Rate Snapshots
          </p>
          <div className="divide-y divide-border rounded-lg border border-border">
            {reservation.rooms.map((rm) => (
              <div key={rm.id} className="space-y-2 p-3 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="font-medium">{roomTypeName(rm.roomTypeId)}</span>
                    <span className="ml-2 text-xs text-muted-foreground">
                      {ratePlanName(rm.ratePlanId)} · Qty {rm.quantity} · {rm.adults}A /{' '}
                      {rm.children}C
                    </span>
                  </div>
                  <span className="font-semibold">
                    {reservation.currency} {rm.subtotalAmount.toFixed(2)}
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {rm.nightlyRates.map((nr) => (
                    <span
                      key={nr.date}
                      className="rounded border border-border bg-background px-2 py-0.5 text-xs text-muted-foreground"
                    >
                      {nr.date}: {nr.currency} {nr.baseRate.toFixed(2)}
                    </span>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>

        {reservation.history && reservation.history.length > 0 && (
          <div className="space-y-2">
            <p className="flex items-center gap-1.5 text-xs font-medium uppercase text-muted-foreground">
              <History className="h-3.5 w-3.5" />
              Reservation History
            </p>
            <div className="divide-y divide-border rounded-lg border border-border text-xs">
              {reservation.history.map((h) => (
                <div key={h.id} className="flex items-center justify-between px-3 py-2">
                  <span className="font-medium">{h.action}</span>
                  <span className="text-muted-foreground">
                    {new Date(h.createdAt).toLocaleString()}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

