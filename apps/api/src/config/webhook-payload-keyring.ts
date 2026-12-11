export interface WebhookPayloadKeyring {
  currentVersion: number;
  keys: ReadonlyMap<number, Buffer>;
}

function validVersion(version: unknown): version is number {
  return typeof version === 'number' && Number.isInteger(version) && version >= 1 && version <= 2_147_483_647;
}

export function readWebhookPayloadKeyring(
  configuredVersion: number | string | undefined,
  encodedKeys: string | undefined,
  credentialKey: string,
  previousCredentialKeys: string,
): WebhookPayloadKeyring | undefined {
  if (configuredVersion === undefined && encodedKeys === undefined) return undefined;

  try {
    const currentVersion = typeof configuredVersion === 'string' && /^[1-9]\d{0,9}$/.test(configuredVersion)
      ? Number(configuredVersion)
      : configuredVersion;
    if (!validVersion(currentVersion) || !encodedKeys) throw new Error();
    const entries: unknown = JSON.parse(encodedKeys);
    if (!Array.isArray(entries) || entries.length < 1 || entries.length > 32) throw new Error();

    const previous: Record<string, string> = previousCredentialKeys ? JSON.parse(previousCredentialKeys) : {};
    const usedKeys = new Set([credentialKey, ...Object.values(previous)]);
    const keys = new Map<number, Buffer>();
    for (const entry of entries as unknown[]) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry) ||
          Object.keys(entry).length !== 2 || !('version' in entry) || !('key' in entry) ||
          !validVersion(entry.version) || typeof entry.key !== 'string' ||
          keys.has(entry.version) || usedKeys.has(entry.key)) throw new Error();

      const bytes = Buffer.from(entry.key, 'base64');
      if (bytes.length !== 32 || bytes.toString('base64') !== entry.key ||
          bytes.every((byte) => byte === bytes[0])) throw new Error();
      keys.set(entry.version, bytes);
      usedKeys.add(entry.key);
    }
    if (!keys.has(currentVersion)) throw new Error();
    return { currentVersion, keys };
  } catch {
    throw new Error('Invalid OTA webhook payload encryption key configuration');
  }
}
