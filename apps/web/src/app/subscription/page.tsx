'use client';

import React, { useEffect, useState } from 'react';
import { SubscriptionPlanSummary, TenantSubscriptionSummary } from '@mint/shared';
import { CreditCard } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { apiFetch } from '@/lib/api-client';

export default function SubscriptionPage() {
  const [subscription, setSubscription] = useState<TenantSubscriptionSummary | null>(null);
  const [plans, setPlans] = useState<SubscriptionPlanSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      setLoading(true);
      setError(null);
      try {
        const [sub, allPlans] = await Promise.all([
          apiFetch<TenantSubscriptionSummary>('/subscription'),
          apiFetch<SubscriptionPlanSummary[]>('/subscription/plans'),
        ]);
        setSubscription(sub);
        setPlans(allPlans);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to load subscription details');
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  if (loading) {
    return <div className="p-6 text-sm text-muted-foreground">Loading subscription...</div>;
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Subscription &amp; Plan Limits</h1>
        <p className="text-sm text-muted-foreground">
          Provider-independent SaaS subscription overview (payment gateway integration deferred).
        </p>
      </div>

      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700">
          {error}
        </div>
      )}

      {subscription && (
        <Card>
          <CardHeader className="flex flex-row items-center justify-between">
            <div>
              <CardTitle className="flex items-center gap-2">
                <CreditCard className="h-5 w-5 text-primary" />
                {subscription.plan.name} Plan
              </CardTitle>
              <CardDescription>
                Billing interval: {subscription.billingInterval} · Period ends{' '}
                {new Date(subscription.currentPeriodEnd).toLocaleDateString()}
              </CardDescription>
            </div>
            <Badge variant="success">{subscription.status}</Badge>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <div className="rounded-lg border border-border bg-background p-4">
              <p className="text-xs font-medium uppercase text-muted-foreground">Properties Used</p>
              <p className="mt-1 text-2xl font-bold">
                {subscription.usage.propertiesCount} / {subscription.plan.maxProperties}
              </p>
            </div>
            <div className="rounded-lg border border-border bg-background p-4">
              <p className="text-xs font-medium uppercase text-muted-foreground">Room Types Used</p>
              <p className="mt-1 text-2xl font-bold">
                {subscription.usage.roomTypesCount} / {subscription.plan.maxRoomTypes}
              </p>
            </div>
          </CardContent>
        </Card>
      )}

      <div className="grid gap-4 sm:grid-cols-3">
        {plans.map((plan) => (
          <Card key={plan.id}>
            <CardHeader>
              <div className="flex items-center justify-between">
                <CardTitle>{plan.name}</CardTitle>
                {subscription?.plan.code === plan.code && <Badge>Current</Badge>}
              </div>
              <CardDescription>
                {plan.currency} {(plan.monthlyPriceCents / 100).toLocaleString()} / month
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-1 text-sm text-muted-foreground">
              <p>Up to {plan.maxProperties} properties</p>
              <p>Up to {plan.maxRoomTypes} room types</p>
            </CardContent>
          </Card>
        ))}
      </div>
    </div>
  );
}

