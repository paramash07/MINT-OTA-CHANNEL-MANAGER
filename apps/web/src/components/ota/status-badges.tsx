'use client';

import React from 'react';
import { Badge } from '@/components/ui/badge';
import { SyncReadiness } from '@/lib/ota/types';
import { accountStatusLabel, blockerLabel, mappingStatusLabel } from '@/lib/ota/ota-ui';
import { cn } from '@/lib/utils';

const ERROR_CLASSES = 'border-red-200 bg-red-50 text-red-700';

export function AccountStatusBadge({ status }: { status: string }) {
  const variant =
    status === 'CONNECTED' ? 'success' : status === 'DISABLED' || status === 'CONNECTING' ? 'warning' : 'outline';
  return (
    <Badge variant={variant} className={cn(status === 'ERROR' && ERROR_CLASSES)}>
      {accountStatusLabel(status)}
    </Badge>
  );
}

export function MappingStatusBadge({ status }: { status: string }) {
  const variant = status === 'ACTIVE' ? 'success' : status === 'INACTIVE' ? 'warning' : 'outline';
  return (
    <Badge variant={variant} className={cn(status === 'INVALID' && ERROR_CLASSES)}>
      {mappingStatusLabel(status)}
    </Badge>
  );
}

/**
 * Read-only readiness computed by the backend. "Mapping complete" means a future
 * sync could publish this mapping; nothing has been sent to the OTA.
 */
export function SyncReadinessBadge({ readiness }: { readiness: SyncReadiness }) {
  if (readiness.ready) {
    return (
      <div className="space-y-1">
        <Badge variant="success">Mapping complete</Badge>
        <p className="text-[11px] text-muted-foreground">
          Eligible for future synchronization. Nothing has been sent to the OTA.
        </p>
      </div>
    );
  }
  return (
    <div className="space-y-1">
      <Badge variant="warning">Not ready</Badge>
      <ul className="flex flex-wrap gap-1" aria-label="Sync readiness blockers">
        {readiness.blockers.map((blocker) => (
          <li
            key={blocker}
            className="rounded border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[11px] text-amber-800"
          >
            {blockerLabel(blocker)}
          </li>
        ))}
      </ul>
    </div>
  );
}
