'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import {
  PaginatedResponse,
  Permission,
  PropertySummary,
  RoomTypeSummary,
} from '@mint/shared';
import { BedDouble, Plus } from 'lucide-react';
import { useAuth } from '@/components/auth/auth-provider';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { apiFetch } from '@/lib/api-client';

export default function PropertyDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { hasPermission } = useAuth();

  const [property, setProperty] = useState<PropertySummary | null>(null);
  const [roomTypes, setRoomTypes] = useState<RoomTypeSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [propForm, setPropForm] = useState({
    name: '',
    city: '',
    address: '',
    contactEmail: '',
    contactPhone: '',
  });
  const [savingProp, setSavingProp] = useState(false);

  const [showRoomForm, setShowRoomForm] = useState(false);
  const [editingRoomId, setEditingRoomId] = useState<string | null>(null);
  const [roomForm, setRoomForm] = useState({
    code: '',
    name: '',
    description: '',
    totalPhysicalRooms: 10,
    maxOccupancy: 3,
    maxAdults: 2,
    maxChildren: 1,
    defaultBaseRate: 4500,
  });
  const [savingRoom, setSavingRoom] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [prop, rooms] = await Promise.all([
        apiFetch<PropertySummary>(`/properties/${id}`),
        apiFetch<PaginatedResponse<RoomTypeSummary>>(`/properties/${id}/room-types`),
      ]);
      setProperty(prop);
      setPropForm({
        name: prop.name,
        city: prop.city,
        address: prop.address ?? '',
        contactEmail: prop.contactEmail ?? '',
        contactPhone: prop.contactPhone ?? '',
      });
      setRoomTypes(rooms.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load property details');
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  async function handleUpdateProperty(e: React.FormEvent) {
    e.preventDefault();
    setSavingProp(true);
    setError(null);
    try {
      const updated = await apiFetch<PropertySummary>(`/properties/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(propForm),
      });
      setProperty(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update property');
    } finally {
      setSavingProp(false);
    }
  }

  async function handleSaveRoomType(e: React.FormEvent) {
    e.preventDefault();
    setSavingRoom(true);
    setError(null);
    try {
      if (editingRoomId) {
        await apiFetch(`/properties/${id}/room-types/${editingRoomId}`, {
          method: 'PATCH',
          body: JSON.stringify({
            name: roomForm.name,
            description: roomForm.description,
            totalPhysicalRooms: Number(roomForm.totalPhysicalRooms),
            maxOccupancy: Number(roomForm.maxOccupancy),
            maxAdults: Number(roomForm.maxAdults),
            maxChildren: Number(roomForm.maxChildren),
            defaultBaseRate: Number(roomForm.defaultBaseRate),
          }),
        });
      } else {
        await apiFetch(`/properties/${id}/room-types`, {
          method: 'POST',
          body: JSON.stringify({
            ...roomForm,
            totalPhysicalRooms: Number(roomForm.totalPhysicalRooms),
            maxOccupancy: Number(roomForm.maxOccupancy),
            maxAdults: Number(roomForm.maxAdults),
            maxChildren: Number(roomForm.maxChildren),
            defaultBaseRate: Number(roomForm.defaultBaseRate),
          }),
        });
      }
      setShowRoomForm(false);
      setEditingRoomId(null);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save room type');
    } finally {
      setSavingRoom(false);
    }
  }

  if (loading) {
    return <div className="p-6 text-sm text-muted-foreground">Loading property...</div>;
  }

  if (!property) {
    return (
      <div className="space-y-4">
        <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700">
          {error || 'Property not found'}
        </div>
        <Button variant="outline" asChild>
          <Link href="/properties">Back to Properties</Link>
        </Button>
      </div>
    );
  }

  const canEditProp = hasPermission(Permission.PROPERTIES_WRITE);
  const canEditRoom = hasPermission(Permission.ROOM_TYPES_WRITE);

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-semibold tracking-tight">{property.name}</h1>
            <Badge variant={property.isActive ? 'success' : 'secondary'}>
              {property.isActive ? 'Active' : 'Inactive'}
            </Badge>
          </div>
          <p className="text-sm text-muted-foreground">
            {property.city}, {property.countryCode} · {property.propertyType} · {property.currency}
          </p>
        </div>
        <Button variant="outline" asChild>
          <Link href="/properties">All Properties</Link>
        </Button>
      </div>

      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">
          {error}
        </div>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Property Information</CardTitle>
          <CardDescription>Update contact and location details.</CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleUpdateProperty} className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1">
              <label className="text-xs font-medium">Property Name</label>
              <input
                disabled={!canEditProp}
                value={propForm.name}
                onChange={(e) => setPropForm({ ...propForm, name: e.target.value })}
                className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium">City</label>
              <input
                disabled={!canEditProp}
                value={propForm.city}
                onChange={(e) => setPropForm({ ...propForm, city: e.target.value })}
                className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium">Contact Email</label>
              <input
                type="email"
                disabled={!canEditProp}
                value={propForm.contactEmail}
                onChange={(e) => setPropForm({ ...propForm, contactEmail: e.target.value })}
                className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium">Contact Phone</label>
              <input
                disabled={!canEditProp}
                value={propForm.contactPhone}
                onChange={(e) => setPropForm({ ...propForm, contactPhone: e.target.value })}
                className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
              />
            </div>
            <div className="space-y-1 sm:col-span-2">
              <label className="text-xs font-medium">Address</label>
              <input
                disabled={!canEditProp}
                value={propForm.address}
                onChange={(e) => setPropForm({ ...propForm, address: e.target.value })}
                className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
              />
            </div>
            {canEditProp && (
              <div className="sm:col-span-2">
                <Button type="submit" disabled={savingProp}>
                  {savingProp ? 'Saving...' : 'Save Property Changes'}
                </Button>
              </div>
            )}
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between">
          <div>
            <CardTitle>Room Types</CardTitle>
            <CardDescription>
              Physical room categories for {property.name} (inventory calendars in Phase 5).
            </CardDescription>
          </div>
          {canEditRoom && (
            <Button
              size="sm"
              onClick={() => {
                setEditingRoomId(null);
                setRoomForm({
                  code: '',
                  name: '',
                  description: '',
                  totalPhysicalRooms: 10,
                  maxOccupancy: 3,
                  maxAdults: 2,
                  maxChildren: 1,
                  defaultBaseRate: 4500,
                });
                setShowRoomForm((s) => !s);
              }}
            >
              <Plus className="mr-1.5 h-4 w-4" />
              Add Room Type
            </Button>
          )}
        </CardHeader>
        <CardContent className="space-y-4">
          {showRoomForm && canEditRoom && (
            <form
              onSubmit={handleSaveRoomType}
              className="grid gap-3 rounded-lg border border-border bg-background p-4 sm:grid-cols-3"
            >
              <div className="space-y-1">
                <label className="text-xs font-medium">Code</label>
                <input
                  required
                  disabled={Boolean(editingRoomId)}
                  value={roomForm.code}
                  onChange={(e) => setRoomForm({ ...roomForm, code: e.target.value.toUpperCase() })}
                  placeholder="DLX"
                  className="w-full rounded-md border border-input bg-card px-3 py-1.5 text-sm"
                />
              </div>
              <div className="space-y-1 sm:col-span-2">
                <label className="text-xs font-medium">Room Type Name</label>
                <input
                  required
                  value={roomForm.name}
                  onChange={(e) => setRoomForm({ ...roomForm, name: e.target.value })}
                  placeholder="Deluxe King Room"
                  className="w-full rounded-md border border-input bg-card px-3 py-1.5 text-sm"
                />
              </div>
              <div className="space-y-1 sm:col-span-3">
                <label className="text-xs font-medium">Description</label>
                <input
                  value={roomForm.description}
                  onChange={(e) => setRoomForm({ ...roomForm, description: e.target.value })}
                  className="w-full rounded-md border border-input bg-card px-3 py-1.5 text-sm"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium">Physical Rooms</label>
                <input
                  type="number"
                  min={1}
                  required
                  value={roomForm.totalPhysicalRooms}
                  onChange={(e) =>
                    setRoomForm({ ...roomForm, totalPhysicalRooms: Number(e.target.value) })
                  }
                  className="w-full rounded-md border border-input bg-card px-3 py-1.5 text-sm"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium">Max Adults / Children / Total</label>
                <div className="flex gap-1.5">
                  <input
                    type="number"
                    min={1}
                    value={roomForm.maxAdults}
                    onChange={(e) => setRoomForm({ ...roomForm, maxAdults: Number(e.target.value) })}
                    className="w-1/3 rounded-md border border-input bg-card px-2 py-1.5 text-sm"
                  />
                  <input
                    type="number"
                    min={0}
                    value={roomForm.maxChildren}
                    onChange={(e) =>
                      setRoomForm({ ...roomForm, maxChildren: Number(e.target.value) })
                    }
                    className="w-1/3 rounded-md border border-input bg-card px-2 py-1.5 text-sm"
                  />
                  <input
                    type="number"
                    min={1}
                    value={roomForm.maxOccupancy}
                    onChange={(e) =>
                      setRoomForm({ ...roomForm, maxOccupancy: Number(e.target.value) })
                    }
                    className="w-1/3 rounded-md border border-input bg-card px-2 py-1.5 text-sm"
                  />
                </div>
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium">Default Base Rate ({property.currency})</label>
                <input
                  type="number"
                  min={0}
                  required
                  value={roomForm.defaultBaseRate}
                  onChange={(e) =>
                    setRoomForm({ ...roomForm, defaultBaseRate: Number(e.target.value) })
                  }
                  className="w-full rounded-md border border-input bg-card px-3 py-1.5 text-sm"
                />
              </div>
              <div className="flex gap-2 sm:col-span-3">
                <Button type="submit" size="sm" disabled={savingRoom}>
                  {savingRoom ? 'Saving...' : editingRoomId ? 'Update Room Type' : 'Create Room Type'}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setShowRoomForm(false)}
                >
                  Cancel
                </Button>
              </div>
            </form>
          )}

          {roomTypes.length === 0 ? (
            <div className="flex flex-col items-center py-8 text-center text-sm text-muted-foreground">
              <BedDouble className="mb-2 h-8 w-8" />
              No room types configured for this property yet.
            </div>
          ) : (
            <div className="divide-y divide-border rounded-lg border border-border">
              {roomTypes.map((rt) => (
                <div
                  key={rt.id}
                  className="flex flex-col justify-between gap-2 p-4 sm:flex-row sm:items-center"
                >
                  <div>
                    <div className="flex items-center gap-2">
                      <Badge variant="outline">{rt.code}</Badge>
                      <span className="font-medium">{rt.name}</span>
                      <Badge variant={rt.isActive ? 'success' : 'secondary'}>
                        {rt.isActive ? 'Active' : 'Inactive'}
                      </Badge>
                    </div>
                    {rt.description && (
                      <p className="mt-1 text-xs text-muted-foreground">{rt.description}</p>
                    )}
                    <p className="mt-1 text-xs text-muted-foreground">
                      {rt.totalPhysicalRooms} rooms · Max {rt.maxOccupancy} guests ({rt.maxAdults}A /{' '}
                      {rt.maxChildren}C) · Base {property.currency} {String(rt.defaultBaseRate)}
                    </p>
                  </div>
                  {canEditRoom && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        setEditingRoomId(rt.id);
                        setRoomForm({
                          code: rt.code,
                          name: rt.name,
                          description: rt.description ?? '',
                          totalPhysicalRooms: rt.totalPhysicalRooms,
                          maxOccupancy: rt.maxOccupancy,
                          maxAdults: rt.maxAdults,
                          maxChildren: rt.maxChildren,
                          defaultBaseRate: Number(rt.defaultBaseRate),
                        });
                        setShowRoomForm(true);
                      }}
                    >
                      Edit
                    </Button>
                  )}
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

