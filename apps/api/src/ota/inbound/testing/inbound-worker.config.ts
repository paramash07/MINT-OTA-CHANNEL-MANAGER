import { readWebhookPayloadKeyring } from '../../../config/webhook-payload-keyring';

type StartupCheck = 'OPT_IN_REQUIRED' | 'MODE' | 'NODE_ENV' | 'DATABASE_URL' | 'DATABASE_IDENTITY' |
  'DATABASE_ROLE' | 'FIXTURE_MARKER' | 'FIXTURE_SCOPES' | 'PAYLOAD_KEYRING' | 'FIXTURE_PROBE';

export class InboundWorkerStartupError extends Error {
  constructor(readonly check: StartupCheck) {
    super(check);
  }
}

const inputs = [
  'MINT_OTA_INBOUND_DATABASE_URL', 'MINT_OTA_INBOUND_FIXTURE_MARKER', 'MINT_OTA_INBOUND_FIXTURE_SCOPES_JSON',
  'MINT_OTA_INBOUND_PAYLOAD_KEY_VERSION', 'MINT_OTA_INBOUND_PAYLOAD_KEYS_JSON',
] as const;

const scopeFields = ['tenantId', 'propertyId', 'accountId'] as const;
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;

export type InboundFixtureScope = Record<typeof scopeFields[number], string>;

export interface InboundWorkerConfig {
  databaseName: string;
  databaseUrl: string;
  roleName: string;
  marker: string;
  scopes: InboundFixtureScope[];
  keyVersion: string;
  keysJson: string;
}

export function readStage3DatabaseTarget(value: string | undefined) {
  if (!value) throw new InboundWorkerStartupError('DATABASE_URL');
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new InboundWorkerStartupError('DATABASE_URL');
  }
  const databaseName = url.pathname.slice(1);
  if (!['postgres:', 'postgresql:'].includes(url.protocol) ||
      !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || !url.port || url.hash ||
      !/^mint_ota_stage3_[a-f0-9]{8,32}$/.test(databaseName) ||
      (url.search !== '' && url.search !== '?schema=public')) {
    throw new InboundWorkerStartupError('DATABASE_URL');
  }
  if (url.hostname === 'localhost') url.hostname = '127.0.0.1';
  return { databaseName, roleName: databaseName.replace('stage3_', 'stage3_probe_'), url };
}

function isFixtureScope(candidate: unknown): candidate is InboundFixtureScope {
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return false;
  const scope = candidate as Record<string, unknown>;
  return Object.keys(scope).length === scopeFields.length && scopeFields.every((field) => {
    const value = scope[field];
    return typeof value === 'string' && uuid.test(value);
  });
}

function readFixtureScopes(value: string | undefined): InboundFixtureScope[] {
  let scopes: unknown;
  try {
    scopes = JSON.parse(value ?? 'null');
  } catch {
    throw new InboundWorkerStartupError('FIXTURE_SCOPES');
  }
  if (!Array.isArray(scopes) || scopes.length < 1 || scopes.length > 64 || !scopes.every(isFixtureScope) ||
      new Set(scopes.map((scope) => scopeFields.map((field) => scope[field]).join('/'))).size !== scopes.length) {
    throw new InboundWorkerStartupError('FIXTURE_SCOPES');
  }
  return scopes;
}

export function readInboundWorkerConfig(env: NodeJS.ProcessEnv): InboundWorkerConfig | undefined {
  if (env.MINT_OTA_INBOUND_MODE === undefined) {
    if (inputs.some((name) => env[name] !== undefined)) throw new InboundWorkerStartupError('OPT_IN_REQUIRED');
    return undefined;
  }
  if (env.MINT_OTA_INBOUND_MODE !== 'synthetic') throw new InboundWorkerStartupError('MODE');
  if (env.NODE_ENV !== 'test') throw new InboundWorkerStartupError('NODE_ENV');

  const { databaseName, roleName, url } = readStage3DatabaseTarget(env.MINT_OTA_INBOUND_DATABASE_URL);
  if (url.username !== roleName || !url.password) throw new InboundWorkerStartupError('DATABASE_ROLE');
  url.searchParams.set('schema', 'public');
  url.searchParams.set('connection_limit', '1');
  url.searchParams.set('connect_timeout', '3');
  url.searchParams.set('pool_timeout', '3');

  const marker = env.MINT_OTA_INBOUND_FIXTURE_MARKER;
  if (!marker || !/^[a-f0-9]{64}$/.test(marker)) throw new InboundWorkerStartupError('FIXTURE_MARKER');
  const scopes = readFixtureScopes(env.MINT_OTA_INBOUND_FIXTURE_SCOPES_JSON);
  const keyVersion = env.MINT_OTA_INBOUND_PAYLOAD_KEY_VERSION;
  const keysJson = env.MINT_OTA_INBOUND_PAYLOAD_KEYS_JSON;
  if (!keyVersion || !keysJson) throw new InboundWorkerStartupError('PAYLOAD_KEYRING');
  try {
    const keyring = readWebhookPayloadKeyring(keyVersion, keysJson, '', '');
    for (const bytes of keyring?.keys.values() ?? []) bytes.fill(0);
  } catch {
    throw new InboundWorkerStartupError('PAYLOAD_KEYRING');
  }

  return { databaseName, databaseUrl: url.toString(), roleName, marker, scopes, keyVersion, keysJson };
}
