'use client';

import React, { useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { otaApi } from '@/lib/ota/ota-api';
import {
  CredentialRow,
  credentialRowsToPayload,
  describeApiError,
  DescribedError,
  validateCredentialRows,
  validateExternalId,
  validateExternalName,
} from '@/lib/ota/ota-ui';
import { CreateOtaAccountPayload, OtaAccount, OtaProvider } from '@/lib/ota/types';
import { CredentialFields, newCredentialRow } from './credential-fields';
import { ErrorAlert } from './feedback';

interface CreateAccountFormProps {
  propertyId: string;
  providers: OtaProvider[];
  initialProviderCode?: string;
  canWriteMappings: boolean;
  onCreated: (account: OtaAccount) => void;
  onCancel: () => void;
  onReload: () => void;
}

export function CreateAccountForm({
  propertyId,
  providers,
  initialProviderCode,
  canWriteMappings,
  onCreated,
  onCancel,
  onReload,
}: CreateAccountFormProps) {
  const [providerCode, setProviderCode] = useState(initialProviderCode ?? providers[0]?.code ?? '');
  const [externalPropertyId, setExternalPropertyId] = useState('');
  const [externalPropertyName, setExternalPropertyName] = useState('');
  const [includeCredentials, setIncludeCredentials] = useState(false);
  const [rows, setRows] = useState<CredentialRow[]>(() => [newCredentialRow()]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<DescribedError | string | null>(null);
  const submittingRef = useRef(false);

  function validate(): string | null {
    if (!providerCode) return 'Select an OTA provider.';
    if (canWriteMappings) {
      const hasId = externalPropertyId.trim().length > 0;
      if (!hasId && externalPropertyName.trim().length > 0) {
        return 'Enter the external property ID when providing an external property name.';
      }
      if (hasId) {
        const idError = validateExternalId('External property ID', externalPropertyId);
        if (idError) return idError;
        const nameError = validateExternalName('External property name', externalPropertyName);
        if (nameError) return nameError;
      }
    }
    if (includeCredentials) return validateCredentialRows(rows);
    return null;
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (submittingRef.current) return;
    const invalid = validate();
    if (invalid) {
      setError(invalid);
      return;
    }
    setError(null);

    const payload: CreateOtaAccountPayload = { providerCode };
    if (canWriteMappings && externalPropertyId.trim()) {
      payload.externalPropertyId = externalPropertyId;
      if (externalPropertyName.trim()) payload.externalPropertyName = externalPropertyName;
    }
    if (includeCredentials) payload.credentials = credentialRowsToPayload(rows);

    submittingRef.current = true;
    setSubmitting(true);
    try {
      const created = await otaApi.createAccount(propertyId, payload);
      setRows([newCredentialRow()]);
      setIncludeCredentials(false);
      onCreated(created);
    } catch (err) {
      // Keep every field (including credential rows) so the user can correct and retry.
      setError(describeApiError(err, 'Failed to create OTA account'));
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }

  function handleCancel() {
    setRows([newCredentialRow()]);
    setIncludeCredentials(false);
    onCancel();
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Add OTA channel account</CardTitle>
        <CardDescription>
          Creates the account record for this property. No connection is made to the OTA provider.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={handleSubmit} className="space-y-4" aria-label="Add OTA channel account" autoComplete="off">
          {error && <ErrorAlert error={error} onReload={onReload} />}

          <div className="grid gap-3 sm:grid-cols-3">
            <div className="space-y-1">
              <label htmlFor="ota-create-provider" className="text-xs font-medium">
                OTA provider
              </label>
              <select
                id="ota-create-provider"
                value={providerCode}
                onChange={(e) => setProviderCode(e.target.value)}
                disabled={submitting}
                className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
              >
                {providers.map((p) => (
                  <option key={p.id} value={p.code}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>
            {canWriteMappings && (
              <>
                <div className="space-y-1">
                  <label htmlFor="ota-create-ext-id" className="text-xs font-medium">
                    External property ID (optional)
                  </label>
                  <input
                    id="ota-create-ext-id"
                    value={externalPropertyId}
                    onChange={(e) => setExternalPropertyId(e.target.value)}
                    disabled={submitting}
                    maxLength={150}
                    className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="ota-create-ext-name" className="text-xs font-medium">
                    External property name (optional)
                  </label>
                  <input
                    id="ota-create-ext-name"
                    value={externalPropertyName}
                    onChange={(e) => setExternalPropertyName(e.target.value)}
                    disabled={submitting}
                    maxLength={255}
                    className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                  />
                </div>
              </>
            )}
          </div>

          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={includeCredentials}
              onChange={(e) => setIncludeCredentials(e.target.checked)}
              disabled={submitting}
            />
            Enter credentials now
          </label>
          {includeCredentials && (
            <CredentialFields rows={rows} onChange={setRows} disabled={submitting} idPrefix="ota-create-cred" />
          )}

          <div className="flex gap-2">
            <Button type="submit" size="sm" disabled={submitting || providers.length === 0}>
              {submitting ? 'Creating…' : 'Create account'}
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={handleCancel} disabled={submitting}>
              Cancel
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
