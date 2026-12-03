import { validateEnv } from './env.validation';

describe('validateEnv', () => {
  it('accepts valid PostgreSQL and Redis configuration', () => {
    const key = Buffer.alloc(32, 7).toString('base64');
    const env = validateEnv({
      NODE_ENV: 'development',
      API_PORT: '4000',
      DATABASE_URL: 'postgresql://mint_user:secret@localhost:5432/mint_ota_db?schema=public',
      REDIS_HOST: 'localhost',
      REDIS_PORT: '6379',
      ENCRYPTION_MASTER_KEY: key,
      ENCRYPTION_KEY_VERSION: '1',
    });

    expect(env.API_PORT).toBe(4000);
    expect(env.REDIS_PORT).toBe(6379);
  });

  it('rejects non-PostgreSQL DATABASE_URL', () => {
    expect(() =>
      validateEnv({
        DATABASE_URL: 'file:./dev.db',
      }),
    ).toThrow(/PostgreSQL connection string/);
  });

  it('rejects a missing or weak OTA encryption key', () => {
    expect(() =>
      validateEnv({
        DATABASE_URL: 'postgresql://mint_user:secret@localhost:5432/mint_ota_db',
        ENCRYPTION_MASTER_KEY: 'replace_with_32_byte_base64_key',
      }),
    ).toThrow(/ENCRYPTION_MASTER_KEY/);
  });

  it('rejects an invalid previous key ring', () => {
    expect(() =>
      validateEnv({
        DATABASE_URL: 'postgresql://mint_user:secret@localhost:5432/mint_ota_db',
        ENCRYPTION_MASTER_KEY: Buffer.alloc(32, 4).toString('base64'),
        ENCRYPTION_PREVIOUS_KEYS_JSON: JSON.stringify({ 1: 'too-short' }),
      }),
    ).toThrow(/ENCRYPTION_PREVIOUS_KEYS_JSON/);
  });
});

