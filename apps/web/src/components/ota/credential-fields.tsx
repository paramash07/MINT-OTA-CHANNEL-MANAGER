'use client';

import React, { useRef, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  CREDENTIAL_REQUIREMENTS_NOTE,
  CredentialRow,
  credentialRowsToPayload,
  describeApiError,
  DescribedError,
  validateCredentialRows,
} from '@/lib/ota/ota-ui';
import { ErrorAlert, InfoNote } from './feedback';

// Security notes:
// - Credential values live only in React component state. They are never
//   written to localStorage/sessionStorage, URLs or logs, and are discarded
//   when the owning component unmounts.
// - Inputs are password fields with autofill disabled, and are never
//   pre-filled: the backend never returns stored credential values.

let rowSeq = 0;
export function newCredentialRow(): CredentialRow {
  rowSeq += 1;
  return { id: rowSeq, key: '', value: '' };
}

interface CredentialFieldsProps {
  rows: CredentialRow[];
  onChange: (rows: CredentialRow[]) => void;
  disabled?: boolean;
  idPrefix: string;
}

export function CredentialFields({ rows, onChange, disabled, idPrefix }: CredentialFieldsProps) {
  function update(id: number, patch: Partial<CredentialRow>) {
    onChange(rows.map((row) => (row.id === id ? { ...row, ...patch } : row)));
  }

  return (
    <fieldset className="space-y-2" disabled={disabled}>
      <legend className="text-xs font-medium">Credential fields</legend>
      <InfoNote>{CREDENTIAL_REQUIREMENTS_NOTE}</InfoNote>
      {rows.map((row, index) => (
        <div key={row.id} className="grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
          <div className="space-y-1">
            <label htmlFor={`${idPrefix}-key-${row.id}`} className="text-[11px] text-muted-foreground">
              Field name {index + 1}
            </label>
            <input
              id={`${idPrefix}-key-${row.id}`}
              value={row.key}
              onChange={(e) => update(row.id, { key: e.target.value })}
              autoComplete="off"
              spellCheck={false}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
            />
          </div>
          <div className="space-y-1">
            <label htmlFor={`${idPrefix}-value-${row.id}`} className="text-[11px] text-muted-foreground">
              Value {index + 1}
            </label>
            <input
              id={`${idPrefix}-value-${row.id}`}
              type="password"
              value={row.value}
              onChange={(e) => update(row.id, { value: e.target.value })}
              autoComplete="new-password"
              spellCheck={false}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
            />
          </div>
          <div className="flex items-end">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={`Remove credential field ${index + 1}`}
              disabled={rows.length <= 1}
              onClick={() => onChange(rows.filter((r) => r.id !== row.id))}
            >
              <Trash2 className="h-4 w-4" />
            </Button>
          </div>
        </div>
      ))}
      <Button
        type="button"
        size="sm"
        variant="outline"
        onClick={() => onChange([...rows, newCredentialRow()])}
      >
        <Plus className="mr-1.5 h-3.5 w-3.5" />
        Add field
      </Button>
    </fieldset>
  );
}

interface CredentialEditorProps {
  title: string;
  submitLabel: string;
  idPrefix: string;
  onSubmit: (credentials: Record<string, string>) => Promise<void>;
  onCancel: () => void;
  onReload?: () => void;
}

/** Enter or replace credentials. Values are cleared on success and on cancel. */
export function CredentialEditor({
  title,
  submitLabel,
  idPrefix,
  onSubmit,
  onCancel,
  onReload,
}: CredentialEditorProps) {
  const [rows, setRows] = useState<CredentialRow[]>(() => [newCredentialRow()]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<DescribedError | string | null>(null);
  const submittingRef = useRef(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (submittingRef.current) return;
    const invalid = validateCredentialRows(rows);
    if (invalid) {
      setError(invalid);
      return;
    }
    setError(null);
    submittingRef.current = true;
    setSubmitting(true);
    try {
      await onSubmit(credentialRowsToPayload(rows));
      setRows([newCredentialRow()]);
    } catch (err) {
      // Input is kept so the user can retry; the error text never includes values.
      setError(describeApiError(err, 'Failed to save credentials'));
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }

  function handleCancel() {
    setRows([newCredentialRow()]);
    setError(null);
    onCancel();
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="space-y-3 rounded-lg border border-border p-3"
      aria-label={title}
      autoComplete="off"
    >
      <p className="text-sm font-medium">{title}</p>
      {error && <ErrorAlert error={error} onReload={onReload} />}
      <CredentialFields rows={rows} onChange={setRows} disabled={submitting} idPrefix={idPrefix} />
      <p className="text-[11px] text-muted-foreground">
        Saving replaces all stored credentials for this account. Stored values are never shown.
      </p>
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={submitting}>
          {submitting ? 'Saving…' : submitLabel}
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={handleCancel} disabled={submitting}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
