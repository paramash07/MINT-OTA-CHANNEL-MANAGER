'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  InventoryDayItem,
  PaginatedResponse,
  Permission,
  PropertySummary,
  RoomTypeSummary,
} from '@mint/shared';
import { CalendarRange, Lock, Unlock } from 'lucide-react';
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

export default function InventoryPage() {
  const { hasPermission } = useAuth();
  const canWrite = hasPermission(Permission.INVENTORY_WRITE);

  const [properties, setProperties] = useState<PropertySummary[]>([]);
  const [selectedPropertyId, setSelectedPropertyId] = useState('');
  const [roomTypes, setRoomTypes] = useState<RoomTypeSummary[]>([]);
  const [selectedRoomTypeId, setSelectedRoomTypeId] = useState('');

  const [fromDate, setFromDate] = useState(() => todayIso(0));
  const [toDate, setToDate] = useState(() => todayIso(13));
  const [calendar, setCalendar] = useState<InventoryDayItem[]>([]);

  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const [bulkForm, setBulkForm] = useState({
    fromDate: todayIso(0),
    toDate: todayIso(6),
    totalRooms: '',
    minimumStay: '',
    stopSell: 'keep',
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

  useEffect(() => {
    if (!selectedPropertyId) return;
    (async () => {
      try {
        const res = await apiFetch<PaginatedResponse<RoomTypeSummary>>(
          `/properties/${selectedPropertyId}/room-types?limit=50`,
        );
        setRoomTypes(res.items);
        if (res.items.length > 0) {
          setSelectedRoomTypeId(res.items[0].id);
        } else {
          setSelectedRoomTypeId('');
          setCalendar([]);
          setLoading(false);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to load room types');
        setLoading(false);
      }
    })();
  }, [selectedPropertyId]);

  const loadCalendar = useCallback(async () => {
    if (!selectedPropertyId || !selectedRoomTypeId) return;
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({
        roomTypeId: selectedRoomTypeId,
        from: fromDate,
        to: toDate,
      });
      const items = await apiFetch<InventoryDayItem[]>(
        `/properties/${selectedPropertyId}/inventory?${params.toString()}`,
      );
      setCalendar(items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load inventory calendar');
    } finally {
      setLoading(false);
    }
  }, [selectedPropertyId, selectedRoomTypeId, fromDate, toDate]);

  useEffect(() => {
    void loadCalendar();
  }, [loadCalendar]);

  async function handleToggleStopSell(day: InventoryDayItem) {
    setError(null);
    setSuccess(null);
    setSubmitting(true);
    try {
      await apiFetch(`/properties/${selectedPropertyId}/inventory/stop-sell`, {
        method: 'PATCH',
        headers: { 'idempotency-key': crypto.randomUUID() },
        body: JSON.stringify({
          roomTypeId: selectedRoomTypeId,
          fromDate: day.inventoryDate,
          toDate: day.inventoryDate,
          stopSell: !day.stopSell,
        }),
      });
      setSuccess(`Stop-sell updated for ${day.inventoryDate}`);
      await loadCalendar();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update stop-sell');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleBlockAction(day: InventoryDayItem, action: 'BLOCK' | 'RELEASE') {
    setError(null);
    setSuccess(null);
    setSubmitting(true);
    try {
      await apiFetch(`/properties/${selectedPropertyId}/inventory/block`, {
        method: 'POST',
        headers: { 'idempotency-key': crypto.randomUUID() },
        body: JSON.stringify({
          roomTypeId: selectedRoomTypeId,
          fromDate: day.inventoryDate,
          toDate: day.inventoryDate,
          action,
          rooms: 1,
        }),
      });
      setSuccess(`${action === 'BLOCK' ? 'Blocked' : 'Released'} 1 room on ${day.inventoryDate}`);
      await loadCalendar();
    } catch (err) {
      setError(err instanceof Error ? err.message : `Failed to ${action.toLowerCase()} room`);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleBulkUpdate(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedPropertyId || !selectedRoomTypeId) return;
    setError(null);
    setSuccess(null);
    setSubmitting(true);
    try {
      const payload: Record<string, unknown> = {
        roomTypeId: selectedRoomTypeId,
        fromDate: bulkForm.fromDate,
        toDate: bulkForm.toDate,
      };
      if (bulkForm.totalRooms !== '') payload.totalRooms = Number(bulkForm.totalRooms);
      if (bulkForm.minimumStay !== '') payload.minimumStay = Number(bulkForm.minimumStay);
      if (bulkForm.stopSell !== 'keep') payload.stopSell = bulkForm.stopSell === 'true';

      await apiFetch(`/properties/${selectedPropertyId}/inventory/bulk`, {
        method: 'PUT',
        headers: { 'idempotency-key': crypto.randomUUID() },
        body: JSON.stringify(payload),
      });
      setSuccess(`Bulk inventory updated (${bulkForm.fromDate} to ${bulkForm.toDate})`);
      await loadCalendar();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Bulk update failed');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Centralized Inventory</h1>
        <p className="text-sm text-muted-foreground">
          Manage daily room allotments, blocked rooms, minimum stay, and stop-sell controls.
        </p>
      </div>

      <Card>
        <CardContent className="grid gap-3 pt-5 sm:grid-cols-4">
          <div className="space-y-1">
            <label className="text-xs font-medium">Property</label>
            <select
              value={selectedPropertyId}
              onChange={(e) => setSelectedPropertyId(e.target.value)}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
            >
              {properties.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium">Room Type</label>
            <select
              value={selectedRoomTypeId}
              onChange={(e) => setSelectedRoomTypeId(e.target.value)}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
            >
              {roomTypes.map((rt) => (
                <option key={rt.id} value={rt.id}>
                  {rt.code} — {rt.name}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium">From Date</label>
            <input
              type="date"
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium">To Date</label>
            <input
              type="date"
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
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

      {canWrite && selectedRoomTypeId && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Bulk Date-Range Update</CardTitle>
            <CardDescription>
              Atomically update allotment, minimum stay, or stop-sell across a date range.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleBulkUpdate} className="grid gap-3 sm:grid-cols-6">
              <div className="space-y-1">
                <label className="text-xs font-medium">From</label>
                <input
                  type="date"
                  required
                  value={bulkForm.fromDate}
                  onChange={(e) => setBulkForm({ ...bulkForm, fromDate: e.target.value })}
                  className="w-full rounded-md border border-input bg-background px-2 py-1.5 text-sm"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium">To</label>
                <input
                  type="date"
                  required
                  value={bulkForm.toDate}
                  onChange={(e) => setBulkForm({ ...bulkForm, toDate: e.target.value })}
                  className="w-full rounded-md border border-input bg-background px-2 py-1.5 text-sm"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium">Total Rooms</label>
                <input
                  type="number"
                  min={0}
                  placeholder="Keep"
                  value={bulkForm.totalRooms}
                  onChange={(e) => setBulkForm({ ...bulkForm, totalRooms: e.target.value })}
                  className="w-full rounded-md border border-input bg-background px-2 py-1.5 text-sm"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium">Min Stay</label>
                <input
                  type="number"
                  min={1}
                  placeholder="Keep"
                  value={bulkForm.minimumStay}
                  onChange={(e) => setBulkForm({ ...bulkForm, minimumStay: e.target.value })}
                  className="w-full rounded-md border border-input bg-background px-2 py-1.5 text-sm"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium">Stop-Sell</label>
                <select
                  value={bulkForm.stopSell}
                  onChange={(e) => setBulkForm({ ...bulkForm, stopSell: e.target.value })}
                  className="w-full rounded-md border border-input bg-background px-2 py-1.5 text-sm"
                >
                  <option value="keep">Keep existing</option>
                  <option value="true">Close (Stop-Sell)</option>
                  <option value="false">Open for sale</option>
                </select>
              </div>
              <div className="flex items-end">
                <Button type="submit" className="w-full" size="sm" disabled={submitting}>
                  Apply Bulk
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <CalendarRange className="h-4 w-4 text-primary" />
            Inventory Calendar
          </CardTitle>
        </CardHeader>
        <CardContent>
          {loading ? (
            <p className="py-6 text-sm text-muted-foreground">Loading inventory calendar...</p>
          ) : calendar.length === 0 ? (
            <p className="py-6 text-sm text-muted-foreground">
              Select a property and room type to view inventory.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-border text-xs uppercase text-muted-foreground">
                  <tr>
                    <th className="py-2 pr-4">Date</th>
                    <th className="py-2 pr-4">Total</th>
                    <th className="py-2 pr-4">Blocked</th>
                    <th className="py-2 pr-4">Available</th>
                    <th className="py-2 pr-4">Min Stay</th>
                    <th className="py-2 pr-4">Status</th>
                    {canWrite && <th className="py-2 text-right">Actions</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {calendar.map((day) => (
                    <tr key={day.inventoryDate}>
                      <td className="py-2.5 pr-4 font-medium">{day.inventoryDate}</td>
                      <td className="py-2.5 pr-4">{day.totalRooms}</td>
                      <td className="py-2.5 pr-4">{day.blockedRooms}</td>
                      <td className="py-2.5 pr-4 font-semibold text-primary">
                        {day.availableRooms}
                      </td>
                      <td className="py-2.5 pr-4">{day.minimumStay}n</td>
                      <td className="py-2.5 pr-4">
                        <Badge variant={day.stopSell ? 'warning' : 'success'}>
                          {day.stopSell ? 'Stop-Sell' : 'Open'}
                        </Badge>
                      </td>
                      {canWrite && (
                        <td className="flex justify-end gap-1.5 py-2">
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={submitting || day.availableRooms <= 0}
                            onClick={() => void handleBlockAction(day, 'BLOCK')}
                            title="Block 1 room"
                          >
                            <Lock className="mr-1 h-3 w-3" />
                            Block
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={submitting || day.blockedRooms <= 0}
                            onClick={() => void handleBlockAction(day, 'RELEASE')}
                            title="Release 1 blocked room"
                          >
                            <Unlock className="mr-1 h-3 w-3" />
                            Release
                          </Button>
                          <Button
                            size="sm"
                            variant={day.stopSell ? 'default' : 'secondary'}
                            disabled={submitting}
                            onClick={() => void handleToggleStopSell(day)}
                          >
                            {day.stopSell ? 'Open' : 'Stop-Sell'}
                          </Button>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

