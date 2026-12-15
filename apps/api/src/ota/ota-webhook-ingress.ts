import { INestApplication } from '@nestjs/common';
import { Request, Response, NextFunction } from 'express';
import { OtaWebhookError, OtaWebhookService } from './ota-webhook.service';
import { OTA_WEBHOOK_MAX_BYTES } from './ota-webhook-limits';

export { OTA_WEBHOOK_MAX_BYTES } from './ota-webhook-limits';
const MAX_HEADER_FIELDS = 64;
const BODY_TIMEOUT_MS = 10_000;
const WINDOW_MS = 60_000;
const PER_ADDRESS_LIMIT = 60;
const PROCESS_LIMIT = 600;
const PATH = /^\/api\/v1\/ota\/webhooks\/([^/]+)\/?$/i;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** Mount before Nest registers the ordinary JSON and form parsers. */
export function registerOtaWebhookIngress(app: INestApplication): void {
  const service = app.get(OtaWebhookService);
  const addresses = new Map<string, number>();
  let windowEnd = 0;
  let total = 0;

  app.use((request: Request, response: Response, next: NextFunction): void => {
    const match = request.method === 'POST' ? PATH.exec(request.path) : null;
    if (!match) {
      next();
      return;
    }

    // Do not take the caller's word for its network address. The global cap
    // bounds the number of map entries as well as total accepted requests.
    const now = performance.now();
    if (now >= windowEnd) {
      windowEnd = now + WINDOW_MS;
      total = 0;
      addresses.clear();
    }
    const address = request.socket.remoteAddress ?? '';
    const requests = addresses.get(address) ?? 0;
    if (total >= PROCESS_LIMIT || requests >= PER_ADDRESS_LIMIT) {
      response.set('Retry-After', String(Math.ceil((windowEnd - now) / 1000)));
      respondError(response, new OtaWebhookError(429, 'OTA_WEBHOOK_RATE_LIMITED'));
      return;
    }
    total += 1;
    addresses.set(address, requests + 1);

    void (async () => {
      try {
        const accountId = match[1];
        if (!UUID.test(accountId)) throw new OtaWebhookError(401, 'OTA_WEBHOOK_UNAUTHORIZED');
        const headers = readHeaders(request);
        const rawBody = await readBody(request);
        await service.ingest(accountId, { headers, rawBody });
        response.status(202).json({ accepted: true });
      } catch (error) {
        respondError(response, error);
      }
    })();
  });
}

function readHeaders(request: Request): Readonly<Record<string, string>> {
  if (request.rawHeaders.length > MAX_HEADER_FIELDS * 2) {
    throw new OtaWebhookError(431, 'OTA_WEBHOOK_TOO_MANY_HEADERS');
  }
  const headers = Object.create(null) as Record<string, string>;
  for (let index = 0; index < request.rawHeaders.length; index += 2) {
    const key = request.rawHeaders[index].toLowerCase();
    // Node can join or discard repeated fields in request.headers. Inspect the
    // original list so verifier inputs have exactly one value per header name.
    if (Object.hasOwn(headers, key)) {
      throw new OtaWebhookError(400, 'OTA_WEBHOOK_DUPLICATE_HEADER');
    }
    headers[key] = request.rawHeaders[index + 1];
  }

  if (
    !/^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i.test(headers['content-type'] ?? '') ||
    (headers['content-encoding'] !== undefined && headers['content-encoding'].toLowerCase() !== 'identity') ||
    (headers['transfer-encoding'] !== undefined && headers['transfer-encoding'].toLowerCase() !== 'chunked')
  ) {
    throw new OtaWebhookError(415, 'OTA_WEBHOOK_UNSUPPORTED_MEDIA');
  }
  if (Number(headers['content-length']) > OTA_WEBHOOK_MAX_BYTES) {
    throw new OtaWebhookError(413, 'OTA_WEBHOOK_TOO_LARGE');
  }
  return Object.freeze(headers);
}

function readBody(request: Request): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let bytes = 0;
    const timer = setTimeout(() => fail(new OtaWebhookError(408, 'OTA_WEBHOOK_BODY_TIMEOUT')), BODY_TIMEOUT_MS);

    function cleanup(): void {
      clearTimeout(timer);
      request.off('data', onData);
      request.off('end', onEnd);
      request.off('close', onClose);
      request.off('error', onClose);
    }

    function fail(error: OtaWebhookError): void {
      request.pause();
      cleanup();
      reject(error);
    }

    function onData(chunk: Buffer): void {
      bytes += chunk.length;
      if (bytes > OTA_WEBHOOK_MAX_BYTES) {
        fail(new OtaWebhookError(413, 'OTA_WEBHOOK_TOO_LARGE'));
        return;
      }
      chunks.push(chunk);
    }

    function onEnd(): void {
      cleanup();
      resolve(Buffer.concat(chunks, bytes));
    }

    function onClose(): void {
      fail(new OtaWebhookError(400, 'OTA_WEBHOOK_INCOMPLETE_BODY'));
    }

    request.on('data', onData);
    request.once('end', onEnd);
    request.once('close', onClose);
    request.once('error', onClose);
  });
}

function respondError(response: Response, error: unknown): void {
  if (response.destroyed) return;
  const safe = error instanceof OtaWebhookError ? error : new OtaWebhookError(500, 'OTA_WEBHOOK_UNAVAILABLE');
  response.set('Connection', 'close');
  response.status(safe.status).json({ code: safe.code });
}
