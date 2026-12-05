'use client';

import React from 'react';
import { RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DescribedError } from '@/lib/ota/ota-ui';

interface ErrorAlertProps {
  error: DescribedError | string;
  onRetry?: () => void;
  onReload?: () => void;
  retryLabel?: string;
}

export function ErrorAlert({ error, onRetry, onReload, retryLabel = 'Retry' }: ErrorAlertProps) {
  const described = typeof error === 'string' ? null : error;
  const message = typeof error === 'string' ? error : error.message;
  const showReload =
    onReload && described && (described.kind === 'conflict' || described.kind === 'not_found');

  return (
    <div
      role="alert"
      className="flex flex-col gap-2 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700 sm:flex-row sm:items-center sm:justify-between"
    >
      <span>{message}</span>
      {(onRetry || showReload) && (
        <div className="flex shrink-0 gap-2">
          {onRetry && (
            <Button type="button" size="sm" variant="outline" onClick={onRetry}>
              <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
              {retryLabel}
            </Button>
          )}
          {showReload && (
            <Button type="button" size="sm" variant="outline" onClick={onReload}>
              Reload current data
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

export function SuccessNote({ children }: { children: React.ReactNode }) {
  return (
    <div
      role="status"
      className="rounded-md border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800"
    >
      {children}
    </div>
  );
}

export function InfoNote({ children }: { children: React.ReactNode }) {
  return (
    <p className="rounded-md border border-border bg-muted/40 p-2.5 text-xs text-muted-foreground">
      {children}
    </p>
  );
}
