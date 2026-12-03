import { validateEnv } from './env.validation';

describe('validateEnv', () => {
  it('accepts valid PostgreSQL and Redis configuration', () => {
    const env = validateEnv({
      NODE_ENV: 'development',
      API_PORT: '4000',
      DATABASE_URL: 'postgresql://mint_user:secret@localhost:5432/mint_ota_db?schema=public',
      REDIS_HOST: 'localhost',
      REDIS_PORT: '6379',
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
});

