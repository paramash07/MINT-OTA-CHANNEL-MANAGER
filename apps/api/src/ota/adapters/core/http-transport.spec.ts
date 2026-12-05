import {
  DEFAULT_TIMEOUT_MS,
  GuardedHttpTransport,
  HostAllowlist,
  MAX_RESPONSE_BYTES_LIMIT,
  MAX_TIMEOUT_MS,
  NoNetworkHttpTransport,
  OtaRawHttpConnector,
  OtaRawHttpRequest,
  OtaRawHttpResponse,
} from './http-transport';
import { OtaAdapterError } from './ota-adapter-error';

// Hosts below use the reserved `.test` TLD; they are fixtures, not provider endpoints.
// Every connector here is in-memory: nothing touches the network.

async function* chunks(...parts: Buffer[]): AsyncGenerator<Uint8Array> {
  for (const part of parts) yield part;
}

/** Records requests and serves a scripted in-memory response. */
class FakeConnector implements OtaRawHttpConnector {
  calls: OtaRawHttpRequest[] = [];
  constructor(private readonly respond: (req: OtaRawHttpRequest) => Promise<OtaRawHttpResponse>) {}
  open(request: OtaRawHttpRequest): Promise<OtaRawHttpResponse> {
    this.calls.push(request);
    return this.respond(request);
  }
}

const ok = (body = Buffer.from('ok'), headers: Record<string, string> = {}) =>
  new FakeConnector(async () => ({ status: 200, headers, body: chunks(body) }));

/** A body that yields 1 KiB chunks forever and records how far it was read and whether it was closed. */
function endlessBody() {
  const state = { pulled: 0, closed: false };
  const body: AsyncIterable<Uint8Array> = {
    [Symbol.asyncIterator]() {
      return {
        async next() {
          state.pulled += 1;
          return { done: false, value: Buffer.alloc(1024) };
        },
        async return() {
          state.closed = true;
          return { done: true, value: undefined };
        },
      };
    },
  };
  return { body, state };
}

async function expectCode(p: Promise<unknown>, code: string) {
  await expect(p).rejects.toBeInstanceOf(OtaAdapterError);
  await expect(p).rejects.toMatchObject({ code });
}

describe('NoNetworkHttpTransport', () => {
  it('refuses every request as NOT_CONFIGURED', async () => {
    const p = new NoNetworkHttpTransport().send();
    await expectCode(p, 'OTA_NETWORK_DISABLED');
    await expect(p).rejects.toMatchObject({ category: 'NOT_CONFIGURED', retryable: false });
  });
});

describe('HostAllowlist', () => {
  it('rejects non-https, wildcard, IP, path and user-info entries', () => {
    for (const bad of [
      'http://partner.test',
      'https://*.partner.test',
      'https://10.0.0.1',
      'https://[::1]',
      'https://partner.test/api',
      'https://user:pw@partner.test',
      'not a url',
    ]) {
      expect(() => new HostAllowlist([bad])).toThrow();
    }
  });

  it('allows only exact https host and port matches', () => {
    const list = new HostAllowlist(['https://api.partner.test', 'https://alt.partner.test:8443']);
    expect(list.assertAllowed('https://API.partner.test/v1/x?y=1').hostname).toBe('api.partner.test');
    expect(() => list.assertAllowed('https://alt.partner.test:8443/x')).not.toThrow();
    expect(() => list.assertAllowed('https://alt.partner.test/x')).toThrow(OtaAdapterError);
    expect(() => list.assertAllowed('https://evil.partner.test.attacker.test/')).toThrow(OtaAdapterError);
    expect(() => list.assertAllowed('https://partner.test/')).toThrow(OtaAdapterError);
    expect(() => list.assertAllowed('http://api.partner.test/')).toThrow(OtaAdapterError);
    expect(() => list.assertAllowed('https://u:p@api.partner.test/')).toThrow(OtaAdapterError);
    expect(() => list.assertAllowed('::nonsense')).toThrow(OtaAdapterError);
  });

  it('an empty allowlist (every stub in 8E) allows nothing', () => {
    expect(() => new HostAllowlist([]).assertAllowed('https://api.partner.test/')).toThrow(OtaAdapterError);
  });
});

describe('GuardedHttpTransport', () => {
  const allowlist = new HostAllowlist(['https://api.partner.test']);
  const url = 'https://api.partner.test/v1';

  afterEach(() => jest.restoreAllMocks());

  it('blocks disallowed hosts and Host overrides before the connector is called', async () => {
    const inner = ok();
    const t = new GuardedHttpTransport(inner, { allowlist });
    await expectCode(t.send({ method: 'GET', url: 'https://other.test/' }), 'OTA_HOST_NOT_ALLOWED');
    await expectCode(t.send({ method: 'GET', url, headers: { HOST: 'other.test' } }), 'OTA_HEADER_NOT_ALLOWED');
    expect(inner.calls).toHaveLength(0);
  });

  it('hands the connector manual redirects and its own abort signal, and returns the body', async () => {
    const inner = ok(Buffer.from('hello'));
    const res = await new GuardedHttpTransport(inner, { allowlist }).send({ method: 'POST', url, body: 'x' });
    expect(res.body.toString()).toBe('hello');
    expect(inner.calls[0]).toMatchObject({ method: 'POST', url, redirect: 'manual', body: 'x' });
    expect(inner.calls[0].signal).toBeInstanceOf(AbortSignal);
    expect(inner.calls[0].signal.aborted).toBe(false);
  });

  it('enforces the deadline itself, even when the connector ignores its signal', async () => {
    const inner = new FakeConnector(() => new Promise<never>(() => undefined));
    const t = new GuardedHttpTransport(inner, { allowlist, defaultTimeoutMs: 20 });
    const started = Date.now();
    await expectCode(t.send({ method: 'GET', url }), 'OTA_REQUEST_TIMEOUT');
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(inner.calls[0].signal.aborted).toBe(true);
  });

  it('the deadline also covers a slow body', async () => {
    const inner = new FakeConnector(async () => ({
      status: 200,
      headers: {},
      body: (async function* () {
        yield Buffer.from('a');
        await new Promise((r) => setTimeout(r, 200));
        yield Buffer.from('b');
      })(),
    }));
    await expectCode(new GuardedHttpTransport(inner, { allowlist }).send({ method: 'GET', url, timeoutMs: 20 }), 'OTA_REQUEST_TIMEOUT');
  });

  it('propagates a caller abort to the connector', async () => {
    const inner = new FakeConnector(() => new Promise<never>(() => undefined));
    const caller = new AbortController();
    const p = new GuardedHttpTransport(inner, { allowlist }).send({ method: 'GET', url, signal: caller.signal });
    caller.abort();
    await expectCode(p, 'OTA_REQUEST_ABORTED');
    expect(inner.calls[0].signal.aborted).toBe(true);

    const already = new AbortController();
    already.abort();
    await expectCode(new GuardedHttpTransport(ok(), { allowlist }).send({ method: 'GET', url, signal: already.signal }), 'OTA_REQUEST_ABORTED');
  });

  it('applies the default timeout, caps excessive ones and rejects invalid ones', async () => {
    const spy = jest.spyOn(global, 'setTimeout');
    const t = new GuardedHttpTransport(ok(), { allowlist });
    await t.send({ method: 'GET', url });
    await t.send({ method: 'GET', url, timeoutMs: 10 * MAX_TIMEOUT_MS });
    expect(spy.mock.calls.map((c) => c[1])).toEqual([DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS]);
    for (const bad of [0, -5, NaN, Infinity]) {
      await expectCode(t.send({ method: 'GET', url, timeoutMs: bad }), 'OTA_TIMEOUT_INVALID');
    }
  });

  it('refuses redirects, including ones a connector followed anyway, and closes the body', async () => {
    const responses: Omit<OtaRawHttpResponse, 'body'>[] = [
      { status: 302, headers: { location: 'https://other.test' } },
      { status: 200, headers: {}, redirected: true },
    ];
    for (const response of responses) {
      const { body, state } = endlessBody();
      const inner = new FakeConnector(async () => ({ ...response, body }));
      await expectCode(new GuardedHttpTransport(inner, { allowlist }).send({ method: 'GET', url }), 'OTA_REDIRECT_REFUSED');
      expect(state.closed).toBe(true);
      expect(state.pulled).toBe(0);
      expect(inner.calls[0].signal.aborted).toBe(true);
    }
  });

  it('refuses an oversized declared Content-Length without reading the body', async () => {
    const { body, state } = endlessBody();
    const inner = new FakeConnector(async () => ({ status: 200, headers: { 'Content-Length': '11' }, body }));
    await expectCode(
      new GuardedHttpTransport(inner, { allowlist, maxResponseBytes: 10 }).send({ method: 'GET', url }),
      'OTA_RESPONSE_TOO_LARGE',
    );
    expect(state.pulled).toBe(0);
    expect(state.closed).toBe(true);
  });

  it('stops reading a streamed body as soon as it exceeds the cap', async () => {
    const { body, state } = endlessBody();
    const inner = new FakeConnector(async () => ({ status: 200, headers: {}, body }));
    await expectCode(
      new GuardedHttpTransport(inner, { allowlist, maxResponseBytes: 4 * 1024 }).send({ method: 'GET', url }),
      'OTA_RESPONSE_TOO_LARGE',
    );
    expect(state.pulled).toBe(5);
    expect(state.closed).toBe(true);
    expect(inner.calls[0].signal.aborted).toBe(true);
  });

  it('accepts a body exactly at the cap', async () => {
    const res = await new GuardedHttpTransport(ok(Buffer.alloc(10)), { allowlist, maxResponseBytes: 10 }).send({ method: 'GET', url });
    expect(res.body).toHaveLength(10);
  });

  it('validates its configuration', () => {
    const inner = ok();
    for (const defaultTimeoutMs of [0, -1, 1.5, NaN, Infinity, MAX_TIMEOUT_MS + 1]) {
      expect(() => new GuardedHttpTransport(inner, { allowlist, defaultTimeoutMs })).toThrow(/defaultTimeoutMs/);
    }
    for (const maxResponseBytes of [0, -1, 2.5, NaN, Infinity, MAX_RESPONSE_BYTES_LIMIT + 1]) {
      expect(() => new GuardedHttpTransport(inner, { allowlist, maxResponseBytes })).toThrow(/maxResponseBytes/);
    }
    expect(() => new GuardedHttpTransport(inner, { allowlist: ['https://api.partner.test'] as never })).toThrow(/HostAllowlist/);
  });

  it('wrapping the no-network connector still makes no call', async () => {
    const t = new GuardedHttpTransport(new NoNetworkHttpTransport(), { allowlist });
    await expectCode(t.send({ method: 'POST', url }), 'OTA_NETWORK_DISABLED');
  });
});
