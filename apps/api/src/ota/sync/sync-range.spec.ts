import { monthBuckets, parseLocalDate, toLocalDateString, validateSyncRange } from './sync-range';

describe('parseLocalDate', () => {
  it('accepts real YYYY-MM-DD dates as UTC midnight', () => {
    expect(parseLocalDate('2028-02-29')?.toISOString()).toBe('2028-02-29T00:00:00.000Z');
    expect(toLocalDateString(parseLocalDate('2027-12-31')!)).toBe('2027-12-31');
  });

  it('rejects impossible dates and other formats', () => {
    for (const bad of ['2027-02-29', '2027-13-01', '2027-00-10', '2027-1-01', '20270101', '2027-01-01T00:00:00Z', '', 42, null, undefined]) {
      expect(parseLocalDate(bad)).toBeNull();
    }
  });
});

describe('validateSyncRange', () => {
  it('accepts inclusive ranges from 1 to 366 days', () => {
    expect(validateSyncRange({ from: '2027-03-01', to: '2027-03-01' })).toMatchObject({ ok: true, days: 1 });
    expect(validateSyncRange({ from: '2028-01-01', to: '2028-12-31' })).toMatchObject({ ok: true, days: 366 });
  });

  it('reports why a range is invalid', () => {
    expect(validateSyncRange({ from: '2027-02-30', to: '2027-03-01' })).toEqual({ ok: false, error: 'INVALID_DATE' });
    expect(validateSyncRange({ from: '2027-03-02', to: '2027-03-01' })).toEqual({ ok: false, error: 'END_BEFORE_START' });
    expect(validateSyncRange({ from: '2027-01-01', to: '2028-01-02' })).toEqual({ ok: false, error: 'RANGE_TOO_LONG' });
  });
});

describe('monthBuckets', () => {
  it('expands a range to the whole calendar months it touches', () => {
    expect(monthBuckets({ from: '2027-03-10', to: '2027-03-12' })).toEqual([{ from: '2027-03-01', to: '2027-03-31' }]);
    expect(monthBuckets({ from: '2027-12-30', to: '2028-02-01' })).toEqual([
      { from: '2027-12-01', to: '2027-12-31' },
      { from: '2028-01-01', to: '2028-01-31' },
      { from: '2028-02-01', to: '2028-02-29' },
    ]);
  });

  it('maps overlapping requests to the same buckets so they can coalesce', () => {
    expect(monthBuckets({ from: '2027-04-01', to: '2027-04-02' })).toEqual(
      monthBuckets({ from: '2027-04-20', to: '2027-04-30' }),
    );
  });

  it('produces at most 13 buckets and only valid ranges', () => {
    const buckets = monthBuckets({ from: '2027-01-15', to: '2028-01-15' });
    expect(buckets).toHaveLength(13);
    for (const b of buckets) expect(validateSyncRange(b).ok).toBe(true);
  });

  it('throws on an invalid range', () => {
    expect(() => monthBuckets({ from: '2027-03-02', to: '2027-03-01' })).toThrow(RangeError);
  });
});
