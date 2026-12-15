import { requireIsolatedWebhookDatabase } from './isolated-webhook-database';

describe('webhook E2E database guard', () => {
  it.each([undefined, ''])('requires an explicit URL before database initialization (%s)', (url) => {
    expect(() => requireIsolatedWebhookDatabase(url)).toThrow(/explicit DATABASE_URL/);
  });

  it.each([
    'postgresql://user:secret@localhost:5432/mint_ota_db',
    'postgresql://user:secret@localhost:5432/mint_ota_production',
    'postgresql://user:secret@localhost:5432/mint_ota_stage2_production_84fa7f91',
    'postgresql://user:secret@localhost:5432/mint_ota_stage1_123',
    'postgresql://user:secret@database.example:5432/mint_ota_stage2_84fa7f91',
    'postgresql://user:secret@localhost:5432/mint_ota_stage2_84fa7f91?host=%2Ftmp',
    'postgresql://user:secret@localhost:5432/mint_ota_stage2_84fa7f91?dbname=mint_ota_db',
    'postgresql://user:secret@localhost:5432/mint_ota_stage2_84fa7f91?schema=production',
    'not a URL containing a secret',
  ])('rejects an unsafe URL before database initialization (case %#)', (url) => {
    expect(() => requireIsolatedWebhookDatabase(url)).toThrow(/isolated Stage 2 database|loopback PostgreSQL/);
    expect(() => requireIsolatedWebhookDatabase(url)).not.toThrow(/secret/);
  });

  it('accepts an isolated local database with explicit connection options', () => {
    const url = 'postgresql://user:secret@127.0.0.1:5432/mint_ota_stage2_mappingfix_84fa7f91?schema=public&connection_limit=10';
    expect(requireIsolatedWebhookDatabase(url)).toEqual({ databaseName: 'mint_ota_stage2_mappingfix_84fa7f91', url });
  });
});
