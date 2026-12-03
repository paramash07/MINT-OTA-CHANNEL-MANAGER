'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  MealPlan,
  PaginatedResponse,
  Permission,
  PropertySummary,
  RateDayItem,
  RateHistoryItem,
  RatePlanSummary,
  RoomTypeSummary,
} from '@mint/shared';
import { History, Plus, Tag } from 'lucide-react';
import { useAuth } from '@/components/auth/auth-provider';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { apiFetch } from '@/lib/api-client';

function todayIso(offsetDays = 0): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + offsetDays);
  return d.toISOString().slice(0, 10);
}

export default function RatesPage() {
  const { hasPermission } = useAuth();
  const canWrite = hasPermission(Permission.RATES_WRITE);

  const [properties, setProperties] = useState<PropertySummary[]>([]);
  const [selectedPropertyId, setSelectedPropertyId] = useState('');
  const [roomTypes, setRoomTypes] = useState<RoomTypeSummary[]>([]);
  const [selectedRoomTypeId, setSelectedRoomTypeId] = useState('');
  const [ratePlans, setRatePlans] = useState<RatePlanSummary[]>([]);
  const [selectedRatePlanId, setSelectedRatePlanId] = useState('');

  const [fromDate, setFromDate] = useState(() => todayIso(0));
  const [toDate, setToDate] = useState(() => todayIso(13));
  const [calendar, setCalendar] = useState<RateDayItem[]>([]);
  const [history, setHistory] = useState<RateHistoryItem[]>([]);

  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const [showPlanForm, setShowPlanForm] = useState(false);
  const [planForm, setPlanForm] = useState({
    code: '',
    name: '',
    mealPlan: MealPlan.ROOM_ONLY,
    isRefundable: true,
  });

  const [editingDate, setEditingDate] = useState<string | null>(null);
  const [editRateForm, setEditRateForm] = useState({
    baseRate: '',
    minRate: '',
    maxRate: '',
    reason: '',
    expectedVersion: 1,
  });

  const [bulkForm, setBulkForm] = useState({
    fromDate: todayIso(0),
    toDate: todayIso(6),
    baseRate: '',
    minRate: '',
    maxRate: '',
    reason: '',
  });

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

  const loadPropertyContext = useCallback(async (propertyId: string) => {
    try {
      const [rtRes, rpRes] = await Promise.all([
        apiFetch<PaginatedResponse<RoomTypeSummary>>(`/properties/${propertyId}/room-types?limit=50`),
        apiFetch<RatePlanSummary[]>(`/properties/${propertyId}/rate-plans`),
      ]);
      setRoomTypes(rtRes.items);
      setRatePlans(rpRes);
      setSelectedRoomTypeId((prev) =>
        rtRes.items.some((r) => r.id === prev) ? prev : rtRes.items[0]?.id ?? '',
      );
      setSelectedRatePlanId((prev) =>
        rpRes.some((p) => p.id === prev) ? prev : rpRes[0]?.id ?? '',
      );
      if (rtRes.items.length === 0 || rpRes.length === 0) {
        setCalendar([]);
        setLoading(false);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load property rate context');
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!selectedPropertyId) return;
    void loadPropertyContext(selectedPropertyId);
  }, [selectedPropertyId, loadPropertyContext]);

  const loadCalendarAndHistory = useCallback(async () => {
    if (!selectedPropertyId || !selectedRoomTypeId || !selectedRatePlanId) return;
    setLoading(true);
    setError(null);
    try {
      const calParams = new URLSearchParams({
        roomTypeId: selectedRoomTypeId,
        ratePlanId: selectedRatePlanId,
        from: fromDate,
        to: toDate,
      });
      const histParams = new URLSearchParams({
        roomTypeId: selectedRoomTypeId,
        ratePlanId: selectedRatePlanId,
        limit: '10',
      });
      const [cal, hist] = await Promise.all([
        apiFetch<RateDayItem[]>(`/properties/${selectedPropertyId}/rates?${calParams.toString()}`),
        apiFetch<PaginatedResponse<RateHistoryItem>>(
          `/properties/${selectedPropertyId}/rates/history?${histParams.toString()}`,
        ),
      ]);
      setCalendar(cal);
      setHistory(hist.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load rate calendar');
    } finally {
      setLoading(false);
    }
  }, [selectedPropertyId, selectedRoomTypeId, selectedRatePlanId, fromDate, toDate]);

  useEffect(() => {
    void loadCalendarAndHistory();
  }, [loadCalendarAndHistory]);

  async function handleCreateRatePlan(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedPropertyId) return;
    setError(null);
    setSuccess(null);
    setSubmitting(true);
    try {
      const created = await apiFetch<RatePlanSummary>(
        `/properties/${selectedPropertyId}/rate-plans`,
        {
          method: 'POST',
          body: JSON.stringify(planForm),
        },
      );
      setShowPlanForm(false);
      setPlanForm({ code: '', name: '', mealPlan: MealPlan.ROOM_ONLY, isRefundable: true });
      setSuccess(`Rate plan ${created.code} created`);
      await loadPropertyContext(selectedPropertyId);
      setSelectedRatePlanId(created.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create rate plan');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSaveSingleRate(rateDate: string) {
    setError(null);
    setSuccess(null);
    setSubmitting(true);
    try {
      await apiFetch(`/properties/${selectedPropertyId}/rates/day`, {
        method: 'PUT',
        headers: { 'idempotency-key': crypto.randomUUID() },
        body: JSON.stringify({
          roomTypeId: selectedRoomTypeId,
          ratePlanId: selectedRatePlanId,
          rateDate,
          baseRate: Number(editRateForm.baseRate),
          minRate: editRateForm.minRate ? Number(editRateForm.minRate) : undefined,
          maxRate: editRateForm.maxRate ? Number(editRateForm.maxRate) : undefined,
          expectedVersion: editRateForm.expectedVersion,
          reason: editRateForm.reason || undefined,
        }),
      });
      setEditingDate(null);
      setSuccess(`Updated rate for ${rateDate}`);
      await loadCalendarAndHistory();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update rate');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleBulkUpdate(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedPropertyId || !selectedRoomTypeId || !selectedRatePlanId) return;
    setError(null);
    setSuccess(null);
    setSubmitting(true);
    try {
      await apiFetch(`/properties/${selectedPropertyId}/rates/bulk`, {
        method: 'PUT',
        headers: { 'idempotency-key': crypto.randomUUID() },
        body: JSON.stringify({
          roomTypeId: selectedRoomTypeId,
          ratePlanId: selectedRatePlanId,
          fromDate: bulkForm.fromDate,
          toDate: bulkForm.toDate,
          baseRate: Number(bulkForm.baseRate),
          minRate: bulkForm.minRate ? Number(bulkForm.minRate) : undefined,
          maxRate: bulkForm.maxRate ? Number(bulkForm.maxRate) : undefined,
          reason: bulkForm.reason || undefined,
        }),
      });
      setSuccess(`Bulk rates updated (${bulkForm.fromDate} to ${bulkForm.toDate})`);
      await loadCalendarAndHistory();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Bulk rate update failed');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Centralized Rate Management</h1>
          <p className="text-sm text-muted-foreground">
            Manage rate plans and daily rates per property, room type, and stay date.
          </p>
        </div>
        {canWrite && selectedPropertyId && (
          <Button size="sm" onClick={() => setShowPlanForm((s) => !s)}>
            <Plus className="mr-1.5 h-4 w-4" />
            New Rate Plan
          </Button>
        )}
      </div>

      {showPlanForm && canWrite && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Create Rate Plan</CardTitle>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleCreateRatePlan} className="grid gap-3 sm:grid-cols-4">
              <input
                required
                placeholder="Code (e.g. BAR, BB)"
                value={planForm.code}
                onChange={(e) => setPlanForm({ ...planForm, code: e.target.value.toUpperCase() })}
                className="rounded-md border border-input bg-background px-3 py-2 text-sm"
              />
              <input
                required
                placeholder="Rate Plan Name"
                value={planForm.name}
                onChange={(e) => setPlanForm({ ...planForm, name: e.target.value })}
                className="rounded-md border border-input bg-background px-3 py-2 text-sm"
              />
              <select
                value={planForm.mealPlan}
                onChange={(e) => setPlanForm({ ...planForm, mealPlan: e.target.value as MealPlan })}
                className="rounded-md border border-input bg-background px-3 py-2 text-sm"
              >
                {Object.values(MealPlan).map((mp) => (
                  <option key={mp} value={mp}>
                    {mp}
                  </option>
                ))}
              </select>
              <Button type="submit" disabled={submitting}>
                Create Plan
              </Button>
            </form>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardContent className="grid gap-3 pt-5 sm:grid-cols-5">
          <div className="space-y-1">
            <label className="text-xs font-medium">Property</label>
            <select
              value={selectedPropertyId}
              onChange={(e) => setSelectedPropertyId(e.target.value)}
              className="w-full rounded-md border border-input bg-background px-2.5 py-2 text-sm"
            >
              {properties.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.currency})
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium">Room Type</label>
            <select
              value={selectedRoomTypeId}
              onChange={(e) => setSelectedRoomTypeId(e.target.value)}
              className="w-full rounded-md border border-input bg-background px-2.5 py-2 text-sm"
            >
              {roomTypes.map((rt) => (
                <option key={rt.id} value={rt.id}>
                  {rt.code} — {rt.name}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium">Rate Plan</label>
            <select
              value={selectedRatePlanId}
              onChange={(e) => setSelectedRatePlanId(e.target.value)}
              className="w-full rounded-md border border-input bg-background px-2.5 py-2 text-sm"
            >
              {ratePlans.length === 0 ? (
                <option value="">No rate plans</option>
              ) : (
                ratePlans.map((rp) => (
                  <option key={rp.id} value={rp.id}>
                    {rp.code} — {rp.name}
                  </option>
                ))
              )}
            </select>
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium">From</label>
            <input
              type="date"
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
              className="w-full rounded-md border border-input bg-background px-2.5 py-2 text-sm"
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium">To</label>
            <input
              type="date"
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
              className="w-full rounded-md border border-input bg-background px-2.5 py-2 text-sm"
            />
          </div>
        </CardContent>
      </Card>

      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">
          {error}
        </div>
      )}
      {success && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">
          {success}
        </div>
      )}

      {canWrite && selectedRatePlanId && selectedRoomTypeId && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Bulk Date-Range Rate Update</CardTitle>
            <CardDescription>Apply a validated rate atomically across multiple dates.</CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleBulkUpdate} className="grid gap-3 sm:grid-cols-6">
              <input
                type="date"
                required
                value={bulkForm.fromDate}
                onChange={(e) => setBulkForm({ ...bulkForm, fromDate: e.target.value })}
                className="rounded-md border border-input bg-background px-2 py-1.5 text-sm"
              />
              <input
                type="date"
                required
                value={bulkForm.toDate}
                onChange={(e) => setBulkForm({ ...bulkForm, toDate: e.target.value })}
                className="rounded-md border border-input bg-background px-2 py-1.5 text-sm"
              />
              <input
                type="number"
                step="0.01"
                min="0.01"
                required
                placeholder="Base Rate"
                value={bulkForm.baseRate}
                onChange={(e) => setBulkForm({ ...bulkForm, baseRate: e.target.value })}
                className="rounded-md border border-input bg-background px-2 py-1.5 text-sm"
              />
              <input
                type="number"
                step="0.01"
                min="0.01"
                placeholder="Min Rate (opt)"
                value={bulkForm.minRate}
                onChange={(e) => setBulkForm({ ...bulkForm, minRate: e.target.value })}
                className="rounded-md border border-input bg-background px-2 py-1.5 text-sm"
              />
              <input
                placeholder="Reason (optional)"
                value={bulkForm.reason}
                onChange={(e) => setBulkForm({ ...bulkForm, reason: e.target.value })}
                className="rounded-md border border-input bg-background px-2 py-1.5 text-sm"
              />
              <Button type="submit" size="sm" disabled={submitting}>
                Apply Bulk
              </Button>
            </form>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Tag className="h-4 w-4 text-primary" />
            Daily Rate Calendar
          </CardTitle>
        </CardHeader>
        <CardContent>
          {loading ? (
            <p className="py-6 text-sm text-muted-foreground">Loading rates...</p>
          ) : calendar.length === 0 ? (
            <p className="py-6 text-sm text-muted-foreground">
              Select or create a rate plan to view and manage daily rates.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-border text-xs uppercase text-muted-foreground">
                  <tr>
                    <th className="py-2 pr-4">Date</th>
                    <th className="py-2 pr-4">Base Rate</th>
                    <th className="py-2 pr-4">Min / Max</th>
                    <th className="py-2 pr-4">Status</th>
                    <th className="py-2 pr-4">Ver</th>
                    {canWrite && <th className="py-2 text-right">Edit</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {calendar.map((day) => {
                    const isEditing = editingDate === day.rateDate;
                    return (
                      <tr key={day.rateDate}>
                        <td className="py-2.5 pr-4 font-medium">{day.rateDate}</td>
                        <td className="py-2.5 pr-4 font-semibold text-primary">
                          {isEditing ? (
                            <input
                              type="number"
                              step="0.01"
                              min="0.01"
                              value={editRateForm.baseRate}
                              onChange={(e) =>
                                setEditRateForm({ ...editRateForm, baseRate: e.target.value })
                              }
                              className="w-28 rounded-md border border-input bg-background px-2 py-1 text-sm"
                            />
                          ) : (
                            `${day.currency} ${day.baseRate.toFixed(2)}`
                          )}
                        </td>
                        <td className="py-2.5 pr-4 text-xs text-muted-foreground">
                          {day.minRate ?? '—'} / {day.maxRate ?? '—'}
                        </td>
                        <td className="py-2.5 pr-4">
                          <Badge variant={day.isActive ? 'success' : 'secondary'}>
                            {day.isActive ? 'Active' : 'Inactive'}
                          </Badge>
                        </td>
                        <td className="py-2.5 pr-4 text-xs text-muted-foreground">v{day.version}</td>
                        {canWrite && (
                          <td className="py-2 text-right">
                            {isEditing ? (
                              <div className="flex justify-end gap-1.5">
                                <input
                                  placeholder="Reason"
                                  value={editRateForm.reason}
                                  onChange={(e) =>
                                    setEditRateForm({ ...editRateForm, reason: e.target.value })
                                  }
                                  className="w-28 rounded-md border border-input bg-background px-2 py-1 text-xs"
                                />
                                <Button
                                  size="sm"
                                  disabled={submitting}
                                  onClick={() => void handleSaveSingleRate(day.rateDate)}
                                >
                                  Save
                                </Button>
                                <Button
                                  size="sm"
                                  variant="outline"
                                  onClick={() => setEditingDate(null)}
                                >
                                  Cancel
                                </Button>
                              </div>
                            ) : (
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => {
                                  setEditingDate(day.rateDate);
                                  setEditRateForm({
                                    baseRate: String(day.baseRate),
                                    minRate: day.minRate ? String(day.minRate) : '',
                                    maxRate: day.maxRate ? String(day.maxRate) : '',
                                    reason: '',
                                    expectedVersion: day.version,
                                  });
                                }}
                              >
                                Edit
                              </Button>
                            )}
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {history.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <History className="h-4 w-4 text-primary" />
              Recent Rate Change History
            </CardTitle>
          </CardHeader>
          <CardContent className="divide-y divide-border text-sm">
            {history.map((h) => (
              <div key={h.id} className="flex items-center justify-between py-2">
                <div>
                  <span className="font-medium">{h.rateDate}</span> ·{' '}
                  <span>
                    {h.previousRate !== null ? `${h.currency} ${h.previousRate}` : 'Initial'} →{' '}
                    <strong>
                      {h.currency} {h.newRate}
                    </strong>
                  </span>
                  {h.reason && (
                    <span className="ml-2 text-xs text-muted-foreground">({h.reason})</span>
                  )}
                </div>
                <span className="text-xs text-muted-foreground">
                  {new Date(h.createdAt).toLocaleString()}
                </span>
              </div>
            ))}
          </CardContent>
        </Card>
      )}
    </div>
  );
}

