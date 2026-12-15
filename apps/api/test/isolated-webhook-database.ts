const stage2DatabaseName = /^mint_ota_stage2_(?:(?:fix|lockfix|mappingfix|test)_)?[a-f0-9]{8,32}$/;
const loopbackHosts = new Set(['localhost', '127.0.0.1', '[::1]']);
const numericOptions = new Set(['connection_limit', 'connect_timeout', 'pool_timeout']);

export function requireIsolatedWebhookDatabase(databaseUrl: string | undefined) {
  if (!databaseUrl) throw new Error('Webhook E2E requires an explicit DATABASE_URL for an isolated Stage 2 database');
  let url: URL;
  try {
    url = new URL(databaseUrl);
  } catch {
    throw new Error('Webhook E2E requires a valid PostgreSQL URL for an isolated Stage 2 database');
  }

  const databaseName = url.pathname.slice(1);
  const allowedOptions = [...url.searchParams].every(([key, value]) =>
    url.searchParams.getAll(key).length === 1 &&
    (key === 'schema' ? value === 'public' : numericOptions.has(key) && /^\d+$/.test(value)),
  );
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !loopbackHosts.has(url.hostname) ||
      !stage2DatabaseName.test(databaseName) || url.hash || !allowedOptions) {
    throw new Error('Webhook E2E requires a loopback PostgreSQL database named mint_ota_stage2_<test-id> with an 8–32 digit hexadecimal test ID');
  }
  return { databaseName, url: url.toString() };
}
