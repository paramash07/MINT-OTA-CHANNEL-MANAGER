import { inspect } from 'util';

const REDACTED = '[REDACTED]';

function deepFreezeClone(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return Object.freeze(value.map(deepFreezeClone));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = deepFreezeClone(v);
  }
  return Object.freeze(out);
}

/**
 * In-memory, redacting wrapper around decrypted OTA credentials.
 *
 * - Values live in an ECMAScript private field, so they are invisible to
 *   `JSON.stringify`, `util.inspect`, `console.log`, string templates and
 *   object spreading.
 * - Adapters read individual values with `getString` / `get`; there is no way to
 *   obtain the whole credential object.
 * - `dispose()` drops the values once an attempt finishes.
 *
 * Credential field names are provider-specific and are not defined by MINT until an
 * authorized provider specification is available.
 */
export class CredentialHandle {
  #values: Map<string, unknown> | null;

  constructor(values: Record<string, unknown>) {
    this.#values = new Map(Object.entries(values).map(([k, v]) => [k, deepFreezeClone(v)]));
  }

  /** Field names only (never values). */
  keys(): string[] {
    return this.#values ? [...this.#values.keys()] : [];
  }

  has(key: string): boolean {
    return this.#values?.has(key) ?? false;
  }

  /** The value if it is a string, otherwise `undefined`. */
  getString(key: string): string | undefined {
    const value = this.#values?.get(key);
    return typeof value === 'string' ? value : undefined;
  }

  /** A frozen copy of a (possibly structured) value. */
  get(key: string): unknown {
    return this.#values?.get(key);
  }

  get disposed(): boolean {
    return this.#values === null;
  }

  dispose(): void {
    this.#values?.clear();
    this.#values = null;
  }

  toJSON(): string {
    return REDACTED;
  }

  toString(): string {
    return REDACTED;
  }

  [inspect.custom](): string {
    return `CredentialHandle(${REDACTED})`;
  }
}
