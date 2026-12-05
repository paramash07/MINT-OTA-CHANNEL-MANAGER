'use client';

import React, { useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  describeApiError,
  DescribedError,
  EXTERNAL_ID_MAX,
  EXTERNAL_NAME_MAX,
  validateExternalId,
  validateExternalName,
} from '@/lib/ota/ota-ui';
import { ErrorAlert } from './feedback';
import { MappingStatusBadge } from './status-badges';

export interface MappingValues {
  externalId: string;
  externalName: string | null;
  status: string;
}

interface MappingEditorProps {
  idPrefix: string;
  idLabel: string;
  nameLabel: string;
  initialId: string;
  initialName: string;
  submitLabel: string;
  onSubmit: (externalId: string, externalName: string) => Promise<void>;
  onCancel: () => void;
  onReload: () => void;
}

/**
 * Inline editor for an external ID/name pair. On any failure (including 409)
 * the typed values are kept. The current name is always sent, because the
 * backend clears the name when it is omitted.
 */
export function MappingEditor({
  idPrefix,
  idLabel,
  nameLabel,
  initialId,
  initialName,
  submitLabel,
  onSubmit,
  onCancel,
  onReload,
}: MappingEditorProps) {
  const [externalId, setExternalId] = useState(initialId);
  const [externalName, setExternalName] = useState(initialName);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<DescribedError | string | null>(null);
  const submittingRef = useRef(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (submittingRef.current) return;
    const invalid = validateExternalId(idLabel, externalId) ?? validateExternalName(nameLabel, externalName);
    if (invalid) {
      setError(invalid);
      return;
    }
    setError(null);
    submittingRef.current = true;
    setSubmitting(true);
    try {
      await onSubmit(externalId, externalName);
    } catch (err) {
      setError(describeApiError(err, 'Failed to save mapping'));
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="mt-2 space-y-2 rounded-md border border-border bg-muted/20 p-3" aria-label={submitLabel}>
      {error && <ErrorAlert error={error} onReload={onReload} />}
      <div className="grid gap-2 sm:grid-cols-2">
        <div className="space-y-1">
          <label htmlFor={`${idPrefix}-id`} className="text-xs font-medium">
            {idLabel}
          </label>
          <input
            id={`${idPrefix}-id`}
            value={externalId}
            onChange={(e) => setExternalId(e.target.value)}
            maxLength={EXTERNAL_ID_MAX}
            disabled={submitting}
            className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
          />
        </div>
        <div className="space-y-1">
          <label htmlFor={`${idPrefix}-name`} className="text-xs font-medium">
            {nameLabel} (optional)
          </label>
          <input
            id={`${idPrefix}-name`}
            value={externalName}
            onChange={(e) => setExternalName(e.target.value)}
            maxLength={EXTERNAL_NAME_MAX}
            disabled={submitting}
            className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
          />
        </div>
      </div>
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={submitting}>
          {submitting ? 'Saving…' : submitLabel}
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={onCancel} disabled={submitting}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

interface MappingRowProps {
  idPrefix: string;
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  entityLabel: string;
  idLabel: string;
  nameLabel: string;
  mapping: MappingValues | null;
  canWrite: boolean;
  /**
   * The mapped room type or rate plan is inactive. The backend refuses to map
   * or reactivate it (409), so only deactivating an existing mapping is offered.
   */
  targetInactive?: boolean;
  hint?: string | null;
  extra?: React.ReactNode;
  children?: React.ReactNode;
  onSave: (externalId: string, externalName: string) => Promise<void>;
  onSetActive: (active: boolean) => Promise<void>;
  onReload: () => void;
}

export function MappingRow({
  idPrefix,
  title,
  subtitle,
  entityLabel,
  idLabel,
  nameLabel,
  mapping,
  canWrite,
  targetInactive = false,
  hint,
  extra,
  children,
  onSave,
  onSetActive,
  onReload,
}: MappingRowProps) {
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<DescribedError | null>(null);
  const busyRef = useRef(false);

  async function toggle(active: boolean) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      await onSetActive(active);
    } catch (err) {
      setError(describeApiError(err, `Failed to ${active ? 'activate' : 'deactivate'} ${entityLabel}`));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  return (
    <li className="space-y-2 py-3" data-testid={idPrefix}>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 space-y-0.5">
          <div className="text-sm font-medium">{title}</div>
          {subtitle && <div className="text-xs text-muted-foreground">{subtitle}</div>}
          <div className="text-xs">
            {mapping ? (
              <span className="flex flex-wrap items-center gap-2">
                <span className="font-mono">{mapping.externalId}</span>
                {mapping.externalName && <span className="text-muted-foreground">({mapping.externalName})</span>}
                <MappingStatusBadge status={mapping.status} />
              </span>
            ) : (
              <span className="text-muted-foreground">Not mapped</span>
            )}
          </div>
          {hint && <p className="text-xs text-amber-700">{hint}</p>}
        </div>
        <div className="flex flex-col items-start gap-2 sm:items-end">
          {extra}
          {canWrite && !editing && (
            <div className="flex flex-wrap gap-2">
              {!targetInactive && (
                <Button size="sm" variant="outline" disabled={busy} onClick={() => setEditing(true)}>
                  {mapping ? 'Edit' : 'Map'}
                </Button>
              )}
              {mapping && mapping.status !== 'ACTIVE' && !targetInactive && (
                <Button size="sm" variant="outline" disabled={busy} onClick={() => void toggle(true)}>
                  Activate
                </Button>
              )}
              {mapping && mapping.status === 'ACTIVE' && (
                <Button size="sm" variant="outline" disabled={busy} onClick={() => void toggle(false)}>
                  Deactivate
                </Button>
              )}
            </div>
          )}
        </div>
      </div>
      {error && <ErrorAlert error={error} onReload={onReload} />}
      {canWrite && editing && !targetInactive && (
        <MappingEditor
          idPrefix={`${idPrefix}-edit`}
          idLabel={idLabel}
          nameLabel={nameLabel}
          initialId={mapping?.externalId ?? ''}
          initialName={mapping?.externalName ?? ''}
          submitLabel={mapping ? `Save ${entityLabel}` : `Create ${entityLabel}`}
          onReload={onReload}
          onCancel={() => setEditing(false)}
          onSubmit={async (externalId, externalName) => {
            await onSave(externalId, externalName);
            setEditing(false);
          }}
        />
      )}
      {children}
    </li>
  );
}
