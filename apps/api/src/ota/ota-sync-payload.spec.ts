import { Prisma } from '@prisma/client';
import { AvailabilityUpdate, RateUpdate } from './adapters/core/normalized-types';
import {
  buildIdempotencyKey,
  canonicalJson,
  idempotencyGeneration,
  jobIdempotencyKey,
  MAX_IDEMPOTENCY_GENERATION,
  payloadHash,
  sanitizeSummary,
  summarizeAvailability,
  summarizeRates,
  SUMMARY_MAX_IDS,
  SyncPayloadSummary,
} from './ota-sync-payload';
import { outcomeFromPushResult } from './ota-sync-recorder.service';

describe('canonical payload hashing', () => {
  it('is independent of key order and stable for equal content', () => {
    expect(canonicalJson({ b: 1, a: { d: [2, { z: 1, y: 2 }], c: null } })).toBe(
      canonicalJson({ a: { c: null, d: [2, { y: 2, z: 1 }] }, b: 1 }),
    );
    expect(payloadHash({ x: 1, y: 2 })).toBe(payloadHash({ y: 2, x: 1 }));
    expect(payloadHash({ x: 1 })).not.toBe(payloadHash({ x: 2 }));
    expect(payloadHash({})).toMatch(/^[0-9a-f]{64}$/);
  });

  it('serializes dates and decimals deterministically', () => {
    expect(canonicalJson({ d: new Date('2027-01-01T00:00:00Z'), n: new Prisma.Decimal('10.50') })).toBe(
      '{"d":"2027-01-01T00:00:00.000Z","n":"10.5"}',
    );
  });

  it('builds bounded idempotency keys that differ per account, scope and payload', () => {
    const base = {
      tenantId: 't1',
      accountId: 'a1',
      direction: 'OUTBOUND' as const,
      entityType: 'INVENTORY',
      scopeKey: '2027-01-01..2027-01-31',
      payloadHash: payloadHash([1]),
    };
    const key = buildIdempotencyKey(base);
    expect(key).toMatch(/^ota:v2:[0-9a-f]{64}$/);
    expect(buildIdempotencyKey({ ...base })).toBe(key);
    for (const patch of [{ accountId: 'a2' }, { scopeKey: 'x' }, { payloadHash: payloadHash([2]) }, { entityType: 'RATE' }]) {
      expect(buildIdempotencyKey({ ...base, ...patch })).not.toBe(key);
    }
    const stored = jobIdempotencyKey(key, MAX_IDEMPOTENCY_GENERATION);
    expect(stored.length).toBeLessThanOrEqual(128);
  });

  it('derives per-job keys by generation and parses them back strictly', () => {
    const content = `ota:v2:${'a'.repeat(64)}`;
    expect(jobIdempotencyKey(content, 0)).toBe(`${content}:g0`);
    expect(idempotencyGeneration(jobIdempotencyKey(content, 12), content)).toBe(12);
    expect(idempotencyGeneration(`${content}:g012`, content)).toBeNull();
    expect(idempotencyGeneration(`${content}:gx`, content)).toBeNull();
    expect(idempotencyGeneration(`ota:v2:${'b'.repeat(64)}:g1`, content)).toBeNull();
    for (const bad of [-1, 1.5, NaN, MAX_IDEMPOTENCY_GENERATION + 1]) {
      expect(() => jobIdempotencyKey(content, bad)).toThrow(RangeError);
    }
  });
});

describe('redacted summaries', () => {
  const rates: RateUpdate[] = [
    { externalRoomId: 'R2', externalRatePlanId: 'P1', date: '2027-01-03', amount: '98765.43', currency: 'INR' },
    { externalRoomId: 'R1', externalRatePlanId: 'P1', date: '2027-01-01', amount: '12345.67', currency: 'INR' },
  ];

  it('rate summaries carry counts, dates and external ids but never amounts', () => {
    const s = summarizeRates(rates, 3);
    expect(s).toEqual({
      kind: 'RATE',
      itemCount: 2,
      dateFrom: '2027-01-01',
      dateTo: '2027-01-03',
      externalRoomIds: ['R1', 'R2'],
      externalRatePlanIds: ['P1'],
      currencies: ['INR'],
      skipped: 3,
      truncated: false,
    });
    expect(JSON.stringify(s)).not.toMatch(/98765|12345/);
  });

  it('caps id lists', () => {
    const many: AvailabilityUpdate[] = Array.from({ length: SUMMARY_MAX_IDS + 5 }, (_, i) => ({
      externalRoomId: `R${String(i).padStart(3, '0')}`,
      date: '2027-01-01',
      availableRooms: 1,
      stopSell: false,
      minStay: 1,
      maxStay: null,
    }));
    const s = summarizeAvailability(many);
    expect(s.externalRoomIds).toHaveLength(SUMMARY_MAX_IDS);
    expect(s.truncated).toBe(true);
  });

  it('sanitizeSummary keeps only whitelisted, well-formed fields', () => {
    const hostile = {
      kind: 'RATE',
      itemCount: 1,
      dateFrom: 'not-a-date',
      currencies: ['INR', 'secret'],
      guestEmail: 'jane@example.com',
      credentials: { apiKey: 'x' },
      amount: '100.00',
      accepted: -1,
    } as unknown as SyncPayloadSummary;
    expect(sanitizeSummary(hostile)).toEqual({ kind: 'RATE', itemCount: 1, currencies: ['INR'] });
    expect(sanitizeSummary({ kind: 'NOPE' } as never)).toBeNull();
    expect(sanitizeSummary(undefined)).toBeNull();
  });
});

describe('outcomeFromPushResult', () => {
  const summary = summarizeAvailability([]);

  it('succeeds when every item was accepted', () => {
    const o = outcomeFromPushResult({ items: [{ index: 0, outcome: 'ACCEPTED' }] }, summary);
    expect(o).toMatchObject({ kind: 'SUCCEEDED', summary: { accepted: 1, rejected: 0 } });
  });

  it('treats rejected items as a permanent (non-retryable) failure', () => {
    const o = outcomeFromPushResult(
      { items: [{ index: 0, outcome: 'ACCEPTED' }, { index: 1, outcome: 'REJECTED', errorCode: 'X' }] },
      summary,
    );
    expect(o.kind).toBe('FAILED');
    if (o.kind === 'FAILED') {
      expect(o.error).toMatchObject({ code: 'OTA_ITEMS_REJECTED', retryable: false });
      expect(o.summary).toMatchObject({ accepted: 1, rejected: 1 });
    }
  });
});
