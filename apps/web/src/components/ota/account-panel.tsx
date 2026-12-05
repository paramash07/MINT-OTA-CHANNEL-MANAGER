'use client';

import React, { useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { otaApi } from '@/lib/ota/ota-api';
import {
  connectionHealthText,
  describeApiError,
  DescribedError,
  DISCONNECT_EXPLANATION,
  ENABLE_EXPLANATION,
  formatTimestamp,
  ROTATE_EXPLANATION,
  syncStatusText,
} from '@/lib/ota/ota-ui';
import { OtaAccount } from '@/lib/ota/types';
import { CredentialEditor } from './credential-fields';
import { ErrorAlert, InfoNote, SuccessNote } from './feedback';
import { AccountStatusBadge } from './status-badges';

type PendingConfirm = 'rotate' | 'disconnect' | null;

interface AccountPanelProps {
  propertyId: string;
  account: OtaAccount;
  canWriteAccounts: boolean;
  onAccountChanged: (account: OtaAccount) => void;
  onReload: () => void;
}

export function AccountPanel({
  propertyId,
  account,
  canWriteAccounts,
  onAccountChanged,
  onReload,
}: AccountPanelProps) {
  const [editingCredentials, setEditingCredentials] = useState(false);
  const [confirm, setConfirm] = useState<PendingConfirm>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<DescribedError | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const busyRef = useRef(false);

  async function run(action: () => Promise<OtaAccount>, successMessage: string, fallback: string) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    setSuccess(null);
    try {
      const updated = await action();
      onAccountChanged(updated);
      setConfirm(null);
      setSuccess(successMessage);
    } catch (err) {
      setError(describeApiError(err, fallback));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  const credentialsText = account.credentialsConfigured
    ? `Credentials stored${
        account.credentialsUpdatedAt ? ` · updated ${formatTimestamp(account.credentialsUpdatedAt)}` : ''
      }`
    : account.credentialsRevokedAt
      ? `No credentials stored · revoked ${formatTimestamp(account.credentialsRevokedAt)}`
      : 'No credentials stored';

  const mapping = account.propertyMappings[0];

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center gap-2">
          <CardTitle className="text-base">{account.provider.name}</CardTitle>
          <AccountStatusBadge status={account.status} />
        </div>
        <CardDescription>OTA channel account for this property.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <dl className="grid gap-3 text-sm sm:grid-cols-2">
          <div>
            <dt className="text-xs text-muted-foreground">Credentials</dt>
            <dd>{credentialsText}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Active property mapping</dt>
            <dd>
              {mapping
                ? `${mapping.externalPropertyId}${mapping.externalPropertyName ? ` (${mapping.externalPropertyName})` : ''}`
                : 'None'}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Connection</dt>
            <dd>{connectionHealthText(account)}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Synchronization</dt>
            <dd>{syncStatusText(account)}</dd>
          </div>
          {account.lastErrorCode && (
            <div>
              <dt className="text-xs text-muted-foreground">Last error code</dt>
              <dd className="font-mono text-xs">{account.lastErrorCode}</dd>
            </div>
          )}
        </dl>

        <InfoNote>{ENABLE_EXPLANATION} Synchronization with OTA providers is not available yet.</InfoNote>

        {success && <SuccessNote>{success}</SuccessNote>}
        {error && <ErrorAlert error={error} onReload={onReload} />}

        {canWriteAccounts && (
          <div className="space-y-3">
            <div className="flex flex-wrap gap-2">
              {account.status !== 'CONNECTED' && (
                <Button
                  size="sm"
                  disabled={busy || !account.credentialsConfigured}
                  title={account.credentialsConfigured ? undefined : 'Store credentials before enabling'}
                  onClick={() =>
                    void run(
                      () => otaApi.enableAccount(propertyId, account.id),
                      'Account enabled. The connection has not been verified with the OTA provider.',
                      'Failed to enable account',
                    )
                  }
                >
                  Enable account
                </Button>
              )}
              {account.status !== 'DISABLED' && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() =>
                    void run(
                      () => otaApi.disableAccount(propertyId, account.id),
                      'Account disabled.',
                      'Failed to disable account',
                    )
                  }
                >
                  Disable account
                </Button>
              )}
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => {
                  setSuccess(null);
                  setEditingCredentials(true);
                }}
              >
                {account.credentialsConfigured ? 'Replace credentials' : 'Enter credentials'}
              </Button>
              {account.credentialsConfigured && (
                <Button size="sm" variant="outline" disabled={busy} onClick={() => setConfirm('rotate')}>
                  Rotate encryption
                </Button>
              )}
              {(account.credentialsConfigured || account.status !== 'DISCONNECTED') && (
                <Button
                  size="sm"
                  variant="outline"
                  className="border-red-200 text-red-700 hover:bg-red-50"
                  disabled={busy}
                  onClick={() => setConfirm('disconnect')}
                >
                  Disconnect
                </Button>
              )}
            </div>
            {!account.credentialsConfigured && account.status !== 'CONNECTED' && (
              <p className="text-xs text-muted-foreground">Store credentials before enabling this account.</p>
            )}

            {confirm === 'rotate' && (
              <div role="dialog" aria-label="Confirm credential rotation" className="space-y-2 rounded-lg border border-border p-3">
                <p className="text-sm">{ROTATE_EXPLANATION}</p>
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    disabled={busy}
                    onClick={() =>
                      void run(
                        () => otaApi.rotateCredentials(propertyId, account.id),
                        'Stored credentials were re-encrypted with the current key. The OTA provider was not contacted.',
                        'Failed to rotate credential encryption',
                      )
                    }
                  >
                    Confirm rotation
                  </Button>
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => setConfirm(null)}>
                    Cancel
                  </Button>
                </div>
              </div>
            )}

            {confirm === 'disconnect' && (
              <div
                role="dialog"
                aria-label="Confirm disconnect"
                className="space-y-2 rounded-lg border border-red-200 bg-red-50/40 p-3"
              >
                <p className="text-sm">{DISCONNECT_EXPLANATION}</p>
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    className="bg-red-700 hover:bg-red-800"
                    disabled={busy}
                    onClick={() =>
                      void run(
                        () => otaApi.disconnectAccount(propertyId, account.id),
                        'Account disconnected and stored credentials deleted.',
                        'Failed to disconnect account',
                      )
                    }
                  >
                    Confirm disconnect
                  </Button>
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => setConfirm(null)}>
                    Cancel
                  </Button>
                </div>
              </div>
            )}

            {editingCredentials && (
              <CredentialEditor
                title={account.credentialsConfigured ? 'Replace credentials' : 'Enter credentials'}
                submitLabel="Save credentials"
                idPrefix={`ota-cred-${account.id}`}
                onReload={onReload}
                onCancel={() => setEditingCredentials(false)}
                onSubmit={async (credentials) => {
                  const updated = await otaApi.replaceCredentials(propertyId, account.id, credentials);
                  onAccountChanged(updated);
                  setEditingCredentials(false);
                  setError(null);
                  setSuccess('Credentials saved (encrypted). Stored values are never displayed.');
                }}
              />
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
