'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { PaginatedResponse, RatePlanSummary, RoomTypeSummary } from '@mint/shared';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { apiFetch } from '@/lib/api-client';
import { otaApi } from '@/lib/ota/ota-api';
import { describeApiError, DescribedError, isNotFound } from '@/lib/ota/ota-ui';
import {
  OtaAccount,
  OtaPropertyMapping,
  OtaRatePlanMapping,
  OtaRatePlanRef,
  OtaRoomMapping,
  OtaRoomTypeRef,
} from '@/lib/ota/types';
import { ErrorAlert, InfoNote, SuccessNote } from './feedback';
import { MappingRow } from './mapping-row';
import { SyncReadinessBadge } from './status-badges';

interface MappingData {
  propertyMapping: OtaPropertyMapping | null;
  roomMappings: OtaRoomMapping[];
  ratePlanMappings: OtaRatePlanMapping[];
  roomTypes: OtaRoomTypeRef[];
  ratePlans: OtaRatePlanRef[];
}

interface MappingsPanelProps {
  propertyId: string;
  account: OtaAccount;
  canWriteMappings: boolean;
  /** Called after a property-mapping change, so the account summary can refresh. */
  onPropertyMappingChanged: () => void;
}

function mergeRoomTypes(roomTypes: OtaRoomTypeRef[], roomMappings: OtaRoomMapping[]): OtaRoomTypeRef[] {
  const byId = new Map(roomTypes.map((rt) => [rt.id, rt]));
  for (const m of roomMappings) {
    if (!byId.has(m.roomType.id)) byId.set(m.roomType.id, m.roomType);
  }
  return Array.from(byId.values());
}

function applicableRatePlans(
  roomTypeId: string,
  ratePlans: OtaRatePlanRef[],
  mappings: OtaRatePlanMapping[],
): OtaRatePlanRef[] {
  // Same rule as the backend: a rate plan with no room type applies to every room type.
  const result = new Map(
    ratePlans.filter((rp) => rp.roomTypeId === null || rp.roomTypeId === roomTypeId).map((rp) => [rp.id, rp]),
  );
  for (const m of mappings) {
    if (m.roomType.id === roomTypeId && !result.has(m.ratePlan.id)) result.set(m.ratePlan.id, m.ratePlan);
  }
  return Array.from(result.values());
}

export function MappingsPanel({
  propertyId,
  account,
  canWriteMappings,
  onPropertyMappingChanged,
}: MappingsPanelProps) {
  const [data, setData] = useState<MappingData | null>(null);
  const [loadError, setLoadError] = useState<DescribedError | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const generation = useRef(0);

  const load = useCallback(async () => {
    const current = ++generation.current;
    setLoadError(null);
    try {
      const [propertyMapping, roomMappings, ratePlanMappings, roomTypes, ratePlans] = await Promise.all([
        otaApi.getPropertyMapping(propertyId, account.id).catch((err: unknown) => {
          if (isNotFound(err)) return null;
          throw err;
        }),
        otaApi.listRoomMappings(propertyId, account.id),
        otaApi.listRatePlanMappings(propertyId, account.id),
        apiFetch<PaginatedResponse<RoomTypeSummary>>(
          `/properties/${encodeURIComponent(propertyId)}/room-types?limit=100`,
        ),
        apiFetch<RatePlanSummary[]>(`/properties/${encodeURIComponent(propertyId)}/rate-plans`),
      ]);
      if (current !== generation.current) return;
      setData({
        propertyMapping,
        roomMappings,
        ratePlanMappings,
        roomTypes: roomTypes.items.map((rt) => ({
          id: rt.id,
          code: rt.code,
          name: rt.name,
          isActive: rt.isActive,
        })),
        ratePlans: ratePlans.map((rp) => ({
          id: rp.id,
          code: rp.code,
          name: rp.name,
          roomTypeId: rp.roomTypeId,
          mealPlan: rp.mealPlan,
          isRefundable: rp.isRefundable,
          isActive: rp.isActive,
        })),
      });
    } catch (err) {
      if (current !== generation.current) return;
      setLoadError(describeApiError(err, 'Failed to load mappings'));
    }
  }, [propertyId, account.id]);

  useEffect(() => {
    setData(null);
    setSuccess(null);
    void load();
    return () => {
      // Ignore responses that arrive after the account or property changed.
      generation.current += 1;
    };
  }, [load]);

  // Sync readiness depends on the account status, so refresh when it changes.
  const accountStatus = account.status;
  const firstStatus = useRef(accountStatus);
  useEffect(() => {
    if (firstStatus.current === accountStatus) return;
    firstStatus.current = accountStatus;
    void load();
  }, [accountStatus, load]);

  async function afterWrite(message: string, propertyMappingChanged = false) {
    setSuccess(message);
    if (propertyMappingChanged) onPropertyMappingChanged();
    await load();
  }

  const reload = () => {
    setSuccess(null);
    void load();
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Mappings · {account.provider.name}</CardTitle>
        <CardDescription>
          Link this property, its room types and rate plans to the identifiers issued by the OTA.
          Mappings are stored in MINT only; nothing is sent to the OTA.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        {!canWriteMappings && (
          <InfoNote>You can view mappings. Changing them requires the OTA mappings write permission.</InfoNote>
        )}
        {success && <SuccessNote>{success}</SuccessNote>}
        {loadError && <ErrorAlert error={loadError} onRetry={reload} />}
        {!data && !loadError && (
          <div className="space-y-2" aria-label="Loading mappings">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-10 animate-pulse rounded-md bg-muted/50" />
            ))}
          </div>
        )}
        {data && (
          <MappingSections
            data={data}
            propertyId={propertyId}
            accountId={account.id}
            canWrite={canWriteMappings}
            onReload={reload}
            afterWrite={afterWrite}
          />
        )}
      </CardContent>
    </Card>
  );
}

interface MappingSectionsProps {
  data: MappingData;
  propertyId: string;
  accountId: string;
  canWrite: boolean;
  onReload: () => void;
  afterWrite: (message: string, propertyMappingChanged?: boolean) => Promise<void>;
}

function MappingSections({ data, propertyId, accountId, canWrite, onReload, afterWrite }: MappingSectionsProps) {
  const pm = data.propertyMapping;
  const propertyMappingActive = pm?.status === 'ACTIVE';
  const roomTypes = mergeRoomTypes(data.roomTypes, data.roomMappings);
  const roomMappingByType = new Map(data.roomMappings.map((m) => [m.roomType.id, m]));

  return (
    <>
      <section aria-labelledby={`pm-${accountId}`}>
        <h3 id={`pm-${accountId}`} className="text-sm font-semibold">
          Property mapping
        </h3>
        <ul className="divide-y divide-border">
          <MappingRow
            idPrefix={`pm-row-${accountId}`}
            title="This property"
            entityLabel="property mapping"
            idLabel="External property ID"
            nameLabel="External property name"
            mapping={pm ? { externalId: pm.externalPropertyId, externalName: pm.externalPropertyName, status: pm.status } : null}
            canWrite={canWrite}
            onReload={onReload}
            onSave={async (externalPropertyId, externalPropertyName) => {
              await otaApi.upsertPropertyMapping(propertyId, accountId, { externalPropertyId, externalPropertyName });
              await afterWrite('Property mapping saved.', true);
            }}
            onSetActive={async (active) => {
              await otaApi.setPropertyMappingActive(propertyId, accountId, active);
              await afterWrite(active ? 'Property mapping activated.' : 'Property mapping deactivated.', true);
            }}
          />
        </ul>
      </section>

      <section aria-labelledby={`rm-${accountId}`}>
        <h3 id={`rm-${accountId}`} className="text-sm font-semibold">
          Room and rate-plan mappings
        </h3>
        {roomTypes.length === 0 ? (
          <p className="py-3 text-sm text-muted-foreground">
            This property has no room types yet. Create room types before mapping rooms.
          </p>
        ) : (
          <ul className="divide-y divide-border">
            {roomTypes.map((rt) => {
              const rm = roomMappingByType.get(rt.id) ?? null;
              const needsActivation = !rm || rm.status !== 'ACTIVE';
              const roomHint = !rt.isActive
                ? 'Room type is inactive; it cannot be mapped or reactivated.'
                : needsActivation && !propertyMappingActive
                  ? 'Requires an active property mapping on this account.'
                  : null;
              return (
                <MappingRow
                  key={rt.id}
                  idPrefix={`rm-row-${rt.id}`}
                  title={`${rt.name} (${rt.code})`}
                  subtitle={rt.isActive ? undefined : 'Inactive room type'}
                  entityLabel="room mapping"
                  idLabel="External room ID"
                  nameLabel="External room name"
                  mapping={rm ? { externalId: rm.externalRoomId, externalName: rm.externalRoomName, status: rm.status } : null}
                  canWrite={canWrite}
                  targetInactive={!rt.isActive}
                  hint={roomHint}
                  onReload={onReload}
                  onSave={async (externalRoomId, externalRoomName) => {
                    await otaApi.upsertRoomMapping(propertyId, accountId, rt.id, { externalRoomId, externalRoomName });
                    await afterWrite(`Room mapping for ${rt.name} saved.`);
                  }}
                  onSetActive={async (active) => {
                    await otaApi.setRoomMappingActive(propertyId, accountId, rt.id, active);
                    await afterWrite(`Room mapping for ${rt.name} ${active ? 'activated' : 'deactivated'}.`);
                  }}
                >
                  <RatePlanRows
                    roomType={rt}
                    roomMapping={rm}
                    data={data}
                    propertyId={propertyId}
                    accountId={accountId}
                    canWrite={canWrite}
                    onReload={onReload}
                    afterWrite={afterWrite}
                  />
                </MappingRow>
              );
            })}
          </ul>
        )}
      </section>
    </>
  );
}

interface RatePlanRowsProps {
  roomType: OtaRoomTypeRef;
  roomMapping: OtaRoomMapping | null;
  data: MappingData;
  propertyId: string;
  accountId: string;
  canWrite: boolean;
  onReload: () => void;
  afterWrite: (message: string) => Promise<void>;
}

function RatePlanRows({
  roomType,
  roomMapping,
  data,
  propertyId,
  accountId,
  canWrite,
  onReload,
  afterWrite,
}: RatePlanRowsProps) {
  if (!roomMapping) {
    return (
      <p className="ml-4 border-l border-border pl-3 text-xs text-muted-foreground">
        Map this room type before mapping its rate plans.
      </p>
    );
  }
  const plans = applicableRatePlans(roomType.id, data.ratePlans, data.ratePlanMappings);
  const mappingByPlan = new Map(
    data.ratePlanMappings.filter((m) => m.roomType.id === roomType.id).map((m) => [m.ratePlan.id, m]),
  );

  return (
    <div className="ml-4 border-l border-border pl-3" aria-label={`Rate plans for ${roomType.name}`}>
      <p className="text-xs font-medium text-muted-foreground">Rate plans</p>
      {plans.length === 0 ? (
        <p className="py-2 text-xs text-muted-foreground">No rate plans apply to this room type.</p>
      ) : (
        <ul className="divide-y divide-border">
          {plans.map((rp) => {
            const m = mappingByPlan.get(rp.id) ?? null;
            const needsActivation = !m || m.status !== 'ACTIVE';
            const hint = !rp.isActive
              ? 'Rate plan is inactive; it cannot be mapped or reactivated.'
              : needsActivation && roomMapping.status !== 'ACTIVE'
                ? 'Requires an active room mapping for this room type.'
                : null;
            return (
              <MappingRow
                key={rp.id}
                idPrefix={`rp-row-${roomType.id}-${rp.id}`}
                title={`${rp.name} (${rp.code})`}
                subtitle={`${rp.mealPlan} · ${rp.isRefundable ? 'Refundable' : 'Non-refundable'}${
                  rp.roomTypeId === null ? ' · All room types' : ''
                }`}
                entityLabel="rate-plan mapping"
                idLabel="External rate plan ID"
                nameLabel="External rate plan name"
                mapping={m ? { externalId: m.externalRatePlanId, externalName: m.externalRatePlanName, status: m.status } : null}
                canWrite={canWrite}
                targetInactive={!rp.isActive}
                hint={hint}
                extra={m ? <SyncReadinessBadge readiness={m.syncReadiness} /> : undefined}
                onReload={onReload}
                onSave={async (externalRatePlanId, externalRatePlanName) => {
                  await otaApi.upsertRatePlanMapping(propertyId, accountId, roomType.id, rp.id, {
                    externalRatePlanId,
                    externalRatePlanName,
                  });
                  await afterWrite(`Rate-plan mapping for ${rp.name} saved.`);
                }}
                onSetActive={async (active) => {
                  await otaApi.setRatePlanMappingActive(propertyId, accountId, roomType.id, rp.id, active);
                  await afterWrite(`Rate-plan mapping for ${rp.name} ${active ? 'activated' : 'deactivated'}.`);
                }}
              />
            );
          })}
        </ul>
      )}
    </div>
  );
}
