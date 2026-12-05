import { isIP } from 'net';
import { OtaAdapterError } from './ota-adapter-error';

// HTTP boundary for OTA adapters (Phase 8E).
//
// Adapters never call `fetch`/`http` directly; they receive an `OtaHttpTransport`.
// A network-capable transport must be built as `GuardedHttpTransport` around an
// `OtaRawHttpConnector`; the guard owns the allowlist, the deadline, redirect refusal
// and the streamed response-size cap. Phase 8E ships no network-capable connector:
// the only implementation refuses every request, so no live OTA call can be made.

export type OtaHttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface OtaHttpRequest {
  method: OtaHttpMethod;
  url: string;
  headers?: Readonly<Record<string, string>>;
  body?: string | Buffer;
  /** Total deadline for the exchange (connect, headers and body); the guard applies a default and a ceiling. */
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface OtaHttpResponse {
  status: number;
  headers: Readonly<Record<string, string>>;
  body: Buffer;
}

/** What adapters receive. Must never log headers or bodies. */
export interface OtaHttpTransport {
  send(request: OtaHttpRequest): Promise<OtaHttpResponse>;
}

/** Request handed by the guard to a low-level connector. */
export interface OtaRawHttpRequest {
  method: OtaHttpMethod;
  url: string;
  headers: Readonly<Record<string, string>>;
  body?: string | Buffer;
  /** Aborted by the guard on deadline, caller abort or size violation. */
  signal: AbortSignal;
  /** Connectors must not follow redirects (e.g. fetch `redirect: 'manual'`). */
  redirect: 'manual';
}

/** Response from a low-level connector; the body is streamed so the guard can cap it. */
export interface OtaRawHttpResponse {
  status: number;
  headers: Readonly<Record<string, string>>;
  body: AsyncIterable<Uint8Array>;
  /** Set by connectors that can tell a redirect was followed despite `redirect: 'manual'`. */
  redirected?: boolean;
}

/** Low-level network access. Only ever used wrapped in `GuardedHttpTransport`. */
export interface OtaRawHttpConnector {
  open(request: OtaRawHttpRequest): Promise<OtaRawHttpResponse>;
}

function networkDisabled(): OtaAdapterError {
  return new OtaAdapterError('NOT_CONFIGURED', 'Outbound OTA network access is not enabled in this release', {
    code: 'OTA_NETWORK_DISABLED',
  });
}

/** The only transport/connector available in Phase 8E: every request is refused. */
export class NoNetworkHttpTransport implements OtaHttpTransport, OtaRawHttpConnector {
  async send(): Promise<OtaHttpResponse> {
    throw networkDisabled();
  }

  async open(): Promise<OtaRawHttpResponse> {
    throw networkDisabled();
  }
}

interface AllowedOrigin {
  hostname: string;
  port: string;
}

/**
 * Exact-match allowlist of HTTPS origins (`https://host[:port]`). Entries come only
 * from adapter descriptors / server configuration, never from tenant input or
 * credential fields. No wildcards, no IP literals, no user-info.
 */
export class HostAllowlist {
  private readonly origins: AllowedOrigin[];

  constructor(entries: readonly string[]) {
    this.origins = entries.map((entry) => HostAllowlist.parseEntry(entry));
  }

  get size(): number {
    return this.origins.length;
  }

  private static parseEntry(entry: string): AllowedOrigin {
    let url: URL;
    try {
      url = new URL(entry);
    } catch {
      throw new Error(`Invalid OTA host allowlist entry: ${entry}`);
    }
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      (url.pathname !== '/' && url.pathname !== '') ||
      url.search ||
      url.hash ||
      entry.includes('*') ||
      isIP(url.hostname.replace(/^\[|\]$/g, '')) !== 0
    ) {
      throw new Error(`OTA host allowlist entries must be plain https origins: ${entry}`);
    }
    return { hostname: url.hostname.toLowerCase(), port: url.port };
  }

  /** Throws an `OtaAdapterError` unless the URL is an allowed HTTPS origin. */
  assertAllowed(rawUrl: string): URL {
    let url: URL;
    try {
      url = new URL(rawUrl);
    } catch {
      throw new OtaAdapterError('VALIDATION', 'Malformed outbound OTA URL', { code: 'OTA_URL_MALFORMED' });
    }
    if (url.protocol !== 'https:') {
      throw new OtaAdapterError('VALIDATION', 'Outbound OTA requests must use HTTPS', { code: 'OTA_URL_NOT_HTTPS' });
    }
    if (url.username || url.password) {
      throw new OtaAdapterError('VALIDATION', 'Outbound OTA URLs must not contain credentials', {
        code: 'OTA_URL_USERINFO',
      });
    }
    const hostname = url.hostname.toLowerCase();
    const allowed = this.origins.some((o) => o.hostname === hostname && o.port === url.port);
    if (!allowed) {
      throw new OtaAdapterError('VALIDATION', 'Outbound OTA host is not on the allowlist', {
        code: 'OTA_HOST_NOT_ALLOWED',
      });
    }
    return url;
  }
}

export const DEFAULT_TIMEOUT_MS = 15_000;
export const MAX_TIMEOUT_MS = 60_000;
export const DEFAULT_MAX_RESPONSE_BYTES = 5 * 1024 * 1024;
/** Ceiling for a configured `maxResponseBytes`. */
export const MAX_RESPONSE_BYTES_LIMIT = 20 * 1024 * 1024;

export interface GuardedTransportOptions {
  allowlist: HostAllowlist;
  defaultTimeoutMs?: number;
  maxResponseBytes?: number;
}

function isPositiveInteger(value: unknown, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= max;
}

function timeoutError(): OtaAdapterError {
  return new OtaAdapterError('TIMEOUT', 'The OTA request exceeded its deadline', { code: 'OTA_REQUEST_TIMEOUT' });
}

function abortedError(): OtaAdapterError {
  return new OtaAdapterError('TIMEOUT', 'The OTA request was aborted', { code: 'OTA_REQUEST_ABORTED' });
}

function tooLargeError(httpStatus: number): OtaAdapterError {
  return new OtaAdapterError('VALIDATION', 'OTA provider response exceeded the size limit', {
    code: 'OTA_RESPONSE_TOO_LARGE',
    httpStatus,
  });
}

function headerValue(headers: Readonly<Record<string, string>>, name: string): string | undefined {
  const key = Object.keys(headers).find((k) => k.toLowerCase() === name);
  return key === undefined ? undefined : headers[key];
}

async function closeBody(body: AsyncIterable<Uint8Array>): Promise<void> {
  try {
    await body[Symbol.asyncIterator]().return?.();
  } catch {
    // Closing is best effort; the request signal has already been aborted.
  }
}

/**
 * Wraps a low-level connector with the checks every adapter request must pass. All of
 * them are enforced here, not delegated:
 *
 * - URL: exact allowlisted HTTPS origin, no user-info; a `Host` header override is refused.
 * - Deadline: one timer covers the whole exchange. On expiry the connector's signal is
 *   aborted and the call rejects even if the connector ignores the signal.
 * - Redirects: requested as `manual`; any 3xx (or `redirected: true`) is refused.
 * - Size: a declared `Content-Length` over the cap is refused before reading; the body
 *   is read as a stream and reading stops as soon as the cap is exceeded.
 * - Configuration: timeouts and size limits must be positive integers within ceilings.
 */
export class GuardedHttpTransport implements OtaHttpTransport {
  private readonly allowlist: HostAllowlist;
  private readonly defaultTimeoutMs: number;
  private readonly maxResponseBytes: number;

  constructor(
    private readonly connector: OtaRawHttpConnector,
    options: GuardedTransportOptions,
  ) {
    if (!(options?.allowlist instanceof HostAllowlist)) {
      throw new Error('GuardedHttpTransport requires a HostAllowlist');
    }
    const defaultTimeoutMs = options.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS;
    if (!isPositiveInteger(defaultTimeoutMs, MAX_TIMEOUT_MS)) {
      throw new Error(`defaultTimeoutMs must be an integer between 1 and ${MAX_TIMEOUT_MS}`);
    }
    const maxResponseBytes = options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
    if (!isPositiveInteger(maxResponseBytes, MAX_RESPONSE_BYTES_LIMIT)) {
      throw new Error(`maxResponseBytes must be an integer between 1 and ${MAX_RESPONSE_BYTES_LIMIT}`);
    }
    this.allowlist = options.allowlist;
    this.defaultTimeoutMs = defaultTimeoutMs;
    this.maxResponseBytes = maxResponseBytes;
  }

  async send(request: OtaHttpRequest): Promise<OtaHttpResponse> {
    const url = this.allowlist.assertAllowed(request.url);
    const headers = { ...(request.headers ?? {}) };
    if (headerValue(headers, 'host') !== undefined) {
      throw new OtaAdapterError('VALIDATION', 'The Host header cannot be overridden', { code: 'OTA_HEADER_NOT_ALLOWED' });
    }
    const timeoutMs = this.resolveTimeout(request.timeoutMs);
    if (request.signal?.aborted) throw abortedError();

    const controller = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    let onCallerAbort: (() => void) | undefined;
    const interrupted = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(timeoutError());
      }, timeoutMs);
      onCallerAbort = () => {
        controller.abort();
        reject(abortedError());
      };
      request.signal?.addEventListener('abort', onCallerAbort, { once: true });
    });

    const exchange = this.exchange(url, request, headers, controller);
    // Whichever loses the race must not surface as an unhandled rejection.
    exchange.catch(() => undefined);
    interrupted.catch(() => undefined);

    try {
      return await Promise.race([exchange, interrupted]);
    } catch (error) {
      controller.abort();
      throw error;
    } finally {
      clearTimeout(timer);
      if (onCallerAbort) request.signal?.removeEventListener('abort', onCallerAbort);
    }
  }

  private resolveTimeout(requested: number | undefined): number {
    if (requested === undefined) return this.defaultTimeoutMs;
    if (typeof requested !== 'number' || !Number.isFinite(requested) || requested <= 0) {
      throw new OtaAdapterError('VALIDATION', 'Request timeout must be a positive number of milliseconds', {
        code: 'OTA_TIMEOUT_INVALID',
      });
    }
    return Math.min(Math.ceil(requested), MAX_TIMEOUT_MS);
  }

  private async exchange(
    url: URL,
    request: OtaHttpRequest,
    headers: Record<string, string>,
    controller: AbortController,
  ): Promise<OtaHttpResponse> {
    const response = await this.connector.open({
      method: request.method,
      url: url.toString(),
      headers,
      body: request.body,
      signal: controller.signal,
      redirect: 'manual',
    });

    if ((response.status >= 300 && response.status < 400) || response.redirected) {
      controller.abort();
      await closeBody(response.body);
      throw new OtaAdapterError('VALIDATION', 'OTA provider responded with a redirect, which is not followed', {
        code: 'OTA_REDIRECT_REFUSED',
        httpStatus: response.status,
      });
    }

    const declared = headerValue(response.headers, 'content-length');
    if (declared !== undefined && /^\d+$/.test(declared.trim()) && Number(declared.trim()) > this.maxResponseBytes) {
      controller.abort();
      await closeBody(response.body);
      throw tooLargeError(response.status);
    }

    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of response.body) {
      if (controller.signal.aborted) break;
      total += chunk.byteLength;
      if (total > this.maxResponseBytes) {
        // Leaving the loop closes the stream; aborting releases the connection.
        controller.abort();
        throw tooLargeError(response.status);
      }
      chunks.push(Buffer.from(chunk));
    }
    if (controller.signal.aborted) throw abortedError();
    return { status: response.status, headers: response.headers, body: Buffer.concat(chunks, total) };
  }
}
