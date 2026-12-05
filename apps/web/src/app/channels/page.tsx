'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { PaginatedResponse, Permission, PropertySummary } from '@mint/shared';
import { Globe, Plus } from 'lucide-react';
import { useAuth } from '@/components/auth/auth-provider';
import { AccountPanel } from '@/components/ota/account-panel';
import { CreateAccountForm } from '@/components/ota/create-account-form';
import { ErrorAlert, InfoNote } from '@/components/ota/feedback';
import { MappingsPanel } from '@/components/ota/mappings-panel';
import { AccountStatusBadge } from '@/components/ota/status-badges';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { apiFetch } from '@/lib/api-client';
import { otaApi } from '@/lib/ota/ota-api';
import { describeApiError, DescribedError } from '@/lib/ota/ota-ui';
import { OtaAccount, OtaProvider } from '@/lib/ota/types';
import { cn } from '@/lib/utils';

export default function ChannelsPage() {
  const { hasPermission } = useAuth();
  const canReadAccounts = hasPermission(Permission.OTA_ACCOUNTS_READ);
  const canWriteAccounts = hasPermission(Permission.OTA_ACCOUNTS_WRITE);
  const canReadMappings = hasPermission(Permission.OTA_MAPPINGS_READ);
  const canWriteMappings = hasPermission(Permission.OTA_MAPPINGS_WRITE);

  const [properties, setProperties] = useState<PropertySummary[]>([]);
  const [propertiesLoaded, setPropertiesLoaded] = useState(false);
  const [selectedPropertyId, setSelectedPropertyId] = useState('');

  const [providers, setProviders] = useState<OtaProvider[]>([]);
  const [accounts, setAccounts] = useState<OtaAccount[] | null>(null);
  const [selectedAccountId, setSelectedAccountId] = useState<string | null>(null);
  const [createFor, setCreateFor] = useState<string | null>(null);
  const [error, setError] = useState<DescribedError | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const generation = useRef(0);

  const loadProperties = useCallback(async () => {
    setError(null);
    try {
      // The backend returns only the properties this user may access.
      const res = await apiFetch<PaginatedResponse<PropertySummary>>('/properties?limit=50');
      setProperties(res.items);
      setSelectedPropertyId((current) =>
        current && res.items.some((p) => p.id === current) ? current : (res.items[0]?.id ?? ''),
      );
    } catch (err) {
      setError(describeApiError(err, 'Failed to load properties'));
    } finally {
      setPropertiesLoaded(true);
    }
  }, []);

  useEffect(() => {
    if (!canReadAccounts) return;
    void loadProperties();
  }, [canReadAccounts, loadProperties]);

  const loadAccounts = useCallback(
    async (propertyId: string) => {
      const current = ++generation.current;
      setError(null);
      try {
        const [providerList, accountList] = await Promise.all([
          otaApi.listProviders(propertyId),
          otaApi.listAccounts(propertyId),
        ]);
        if (current !== generation.current) return; // stale: property changed meanwhile
        setProviders(providerList);
        setAccounts(accountList);
        setSelectedAccountId((sel) =>
          sel && accountList.some((a) => a.id === sel) ? sel : (accountList[0]?.id ?? null),
        );
      } catch (err) {
        if (current !== generation.current) return;
        setError(describeApiError(err, 'Failed to load OTA accounts'));
      }
    },
    [],
  );

  useEffect(() => {
    // Reset every piece of state that belongs to the previous property.
    generation.current += 1;
    setProviders([]);
    setAccounts(null);
    setSelectedAccountId(null);
    setCreateFor(null);
    setNotice(null);
    setError(null);
    if (selectedPropertyId) void loadAccounts(selectedPropertyId);
  }, [selectedPropertyId, loadAccounts]);

  const reloadAccounts = useCallback(() => {
    if (selectedPropertyId) void loadAccounts(selectedPropertyId);
  }, [selectedPropertyId, loadAccounts]);

  function replaceAccount(updated: OtaAccount) {
    setAccounts((list) => (list ? list.map((a) => (a.id === updated.id ? updated : a)) : list));
  }

  if (!canReadAccounts) {
    return (
      <Card>
        <CardContent className="py-10 text-center text-sm text-muted-foreground">
          You do not have permission to view OTA channel accounts.
        </CardContent>
      </Card>
    );
  }

  const accountByProvider = new Map((accounts ?? []).map((a) => [a.provider.code, a]));
  const availableProviders = providers.filter((p) => !accountByProvider.has(p.code));
  const selectedAccount = accounts?.find((a) => a.id === selectedAccountId) ?? null;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">OTA Channels</h1>
          <p className="text-sm text-muted-foreground">
            Manage OTA channel accounts, credentials and room/rate-plan mappings for each property.
          </p>
        </div>
        {canWriteAccounts && accounts && availableProviders.length > 0 && !createFor && (
          <Button size="sm" onClick={() => setCreateFor(availableProviders[0].code)}>
            <Plus className="mr-1.5 h-4 w-4" />
            Add account
          </Button>
        )}
      </div>

      <InfoNote>
        Connection testing and synchronization with OTA providers are not available yet. Account and
        mapping changes are stored in MINT only; no data is sent to any OTA.
      </InfoNote>

      <Card>
        <CardContent className="grid gap-3 pt-5 sm:grid-cols-2 lg:grid-cols-4">
          <div className="space-y-1">
            <label htmlFor="ota-property" className="text-xs font-medium">
              Property
            </label>
            <select
              id="ota-property"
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
        </CardContent>
      </Card>

      {error && (
        <ErrorAlert
          error={error}
          onRetry={() => (selectedPropertyId ? reloadAccounts() : void loadProperties())}
        />
      )}
      {notice && (
        <div role="status" className="rounded-md border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">
          {notice}
        </div>
      )}

      {propertiesLoaded && properties.length === 0 && !error && (
        <Card>
          <CardContent className="py-10 text-center text-sm text-muted-foreground">
            No properties are available to your account.
          </CardContent>
        </Card>
      )}

      {createFor && canWriteAccounts && selectedPropertyId && (
        <CreateAccountForm
          key={`${selectedPropertyId}-create`}
          propertyId={selectedPropertyId}
          providers={availableProviders}
          initialProviderCode={createFor}
          canWriteMappings={canWriteMappings}
          onReload={reloadAccounts}
          onCancel={() => setCreateFor(null)}
          onCreated={(created) => {
            setCreateFor(null);
            setNotice(`${created.provider.name} account created. It is not enabled and no connection has been made.`);
            setAccounts((list) => [created, ...(list ?? []).filter((a) => a.id !== created.id)]);
            setSelectedAccountId(created.id);
          }}
        />
      )}

      {selectedPropertyId && (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
          <div className="space-y-6">
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Channel accounts</CardTitle>
              </CardHeader>
              <CardContent>
                {accounts === null ? (
                  error ? (
                    <p className="text-sm text-muted-foreground">Accounts could not be loaded.</p>
                  ) : (
                    <div className="space-y-2" aria-label="Loading OTA accounts">
                      {[1, 2].map((i) => (
                        <div key={i} className="h-12 animate-pulse rounded-md bg-muted/50" />
                      ))}
                    </div>
                  )
                ) : accounts.length === 0 ? (
                  <div className="flex flex-col items-center py-8 text-center">
                    <Globe className="h-10 w-10 text-muted-foreground" />
                    <p className="mt-2 font-medium">No OTA accounts yet</p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {canWriteAccounts
                        ? 'Add an account for one of the providers below.'
                        : 'No OTA accounts have been added for this property.'}
                    </p>
                  </div>
                ) : (
                  <ul className="space-y-2" aria-label="OTA channel accounts">
                    {accounts.map((a) => (
                      <li key={a.id}>
                        <button
                          type="button"
                          onClick={() => setSelectedAccountId(a.id)}
                          aria-pressed={a.id === selectedAccountId}
                          className={cn(
                            'flex w-full items-center justify-between rounded-md border px-3 py-2 text-left text-sm',
                            a.id === selectedAccountId ? 'border-primary bg-primary/5' : 'border-border hover:bg-muted/30',
                          )}
                        >
                          <span className="font-medium">{a.provider.name}</span>
                          <AccountStatusBadge status={a.status} />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-base">Provider catalog</CardTitle>
                <CardDescription>OTA providers available in MINT.</CardDescription>
              </CardHeader>
              <CardContent>
                {providers.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    {accounts === null ? 'Loading providers…' : 'No providers are available.'}
                  </p>
                ) : (
                  <ul className="divide-y divide-border" aria-label="OTA provider catalog">
                    {providers.map((p) => {
                      const existing = accountByProvider.get(p.code);
                      return (
                        <li key={p.id} className="flex items-center justify-between gap-2 py-2 text-sm">
                          <div>
                            <p className="font-medium">{p.name}</p>
                            {p.description && <p className="text-xs text-muted-foreground">{p.description}</p>}
                          </div>
                          {existing ? (
                            <span className="text-xs text-muted-foreground">Account added</span>
                          ) : (
                            canWriteAccounts && (
                              <Button
                                size="sm"
                                variant="outline"
                                aria-label={`Add ${p.name} account`}
                                onClick={() => setCreateFor(p.code)}
                              >
                                Add
                              </Button>
                            )
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </CardContent>
            </Card>
          </div>

          <div className="space-y-6">
            {selectedAccount && (
              <>
                <AccountPanel
                  key={selectedAccount.id}
                  propertyId={selectedPropertyId}
                  account={selectedAccount}
                  canWriteAccounts={canWriteAccounts}
                  onAccountChanged={replaceAccount}
                  onReload={reloadAccounts}
                />
                {canReadMappings ? (
                  <MappingsPanel
                    key={`${selectedPropertyId}-${selectedAccount.id}`}
                    propertyId={selectedPropertyId}
                    account={selectedAccount}
                    canWriteMappings={canWriteMappings}
                    onPropertyMappingChanged={reloadAccounts}
                  />
                ) : (
                  <Card>
                    <CardContent className="py-6 text-center text-sm text-muted-foreground">
                      You do not have permission to view OTA mappings.
                    </CardContent>
                  </Card>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
