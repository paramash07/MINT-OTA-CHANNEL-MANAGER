import React from 'react';
import { ReservationSource, ReservationStatus } from '@mint/shared';
import { Badge } from '@/components/ui/badge';

export function ReservationStatusBadge({ status }: { status: ReservationStatus }) {
  switch (status) {
    case ReservationStatus.CONFIRMED:
      return <Badge variant="success">Confirmed</Badge>;
    case ReservationStatus.MODIFIED:
      return <Badge variant="outline">Modified</Badge>;
    case ReservationStatus.CANCELLED:
      return <Badge variant="secondary">Cancelled</Badge>;
    case ReservationStatus.UNMAPPED_ATTENTION_REQUIRED:
      return <Badge variant="warning">Attention Required</Badge>;
    default:
      return <Badge variant="outline">{status}</Badge>;
  }
}

export function ReservationSourceBadge({ source }: { source: ReservationSource }) {
  return (
    <Badge variant="outline" className="font-normal">
      {source.replace(/_/g, ' ')}
    </Badge>
  );
}

