import { format, inspect } from 'util';
import { CredentialHandle } from './credential-handle';

const SECRET = 'S3cr3t-Value-Do-Not-Leak';

describe('CredentialHandle', () => {
  const make = () => new CredentialHandle({ apiKey: SECRET, nested: { token: SECRET }, port: 443 });

  it('exposes individual values only through explicit accessors', () => {
    const h = make();
    expect(h.getString('apiKey')).toBe(SECRET);
    expect(h.getString('port')).toBeUndefined();
    expect(h.get('port')).toBe(443);
    expect(h.keys().sort()).toEqual(['apiKey', 'nested', 'port']);
    expect(h.has('missing')).toBe(false);
  });

  it('never reveals values through serialization, inspection or string conversion', () => {
    const h = make();
    const renderings = [
      JSON.stringify(h),
      JSON.stringify({ ctx: { credentials: h } }),
      inspect(h, { depth: 10, showHidden: true }),
      inspect({ ctx: h }, { depth: 10 }),
      format('%o %O %s %j', h, h, h, h),
      `${h}`,
      String(h),
      JSON.stringify({ ...h }),
      Object.keys(h).join(','),
    ];
    for (const r of renderings) {
      expect(r).not.toContain(SECRET);
    }
    expect(JSON.stringify(h)).toBe('"[REDACTED]"');
  });

  it('returns frozen copies so adapters cannot mutate or share stored values', () => {
    const source = { nested: { token: SECRET } };
    const h = new CredentialHandle(source);
    const nested = h.get('nested') as { token: string };
    expect(Object.isFrozen(nested)).toBe(true);
    source.nested.token = 'changed';
    expect((h.get('nested') as { token: string }).token).toBe(SECRET);
  });

  it('drops values on dispose', () => {
    const h = make();
    h.dispose();
    expect(h.disposed).toBe(true);
    expect(h.getString('apiKey')).toBeUndefined();
    expect(h.keys()).toEqual([]);
  });
});
