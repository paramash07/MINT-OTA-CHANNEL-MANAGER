import { z } from 'zod';
import { readWebhookPayloadKeyring } from './webhook-payload-keyring';

export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  CORS_ORIGIN: z.string().default('http://localhost:3000'),
  DATABASE_URL: z
    .string()
    .min(1, 'DATABASE_URL is required')
    .refine((val) => val.startsWith('postgresql://') || val.startsWith('postgres://'), {
      message: 'DATABASE_URL must be a PostgreSQL connection string',
    }),
  REDIS_HOST: z.string().min(1).default('localhost'),
  REDIS_PORT: z.coerce.number().int().min(1).max(65535).default(6379),
  REDIS_PASSWORD: z.string().optional().default(''),
  JWT_ACCESS_SECRET: z.string().min(16).default('dev-access-secret-replace-in-prod'),
  JWT_REFRESH_SECRET: z.string().min(16).default('dev-refresh-secret-replace-in-prod'),
  ENCRYPTION_MASTER_KEY: z.string().min(1),
  ENCRYPTION_KEY_VERSION: z.coerce.number().int().min(1).default(1),
  ENCRYPTION_PREVIOUS_KEYS_JSON: z.string().optional().default(''),
  OTA_WEBHOOK_PAYLOAD_KEY_VERSION: z.union([z.number(), z.string()]).optional(),
  OTA_WEBHOOK_PAYLOAD_KEYS_JSON: z.string().optional(),
  MASTER_ADMIN_EMAIL: z.string().optional(),
  MASTER_ADMIN_INITIAL_PASSWORD: z.string().optional(),
});

export type AppEnv = z.infer<typeof envSchema>;

export function validateEnv(config: Record<string, unknown>): AppEnv {
  const parsed = envSchema.safeParse(config);
  if (!parsed.success) {
    const formatted = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Environment validation failed: ${formatted}`);
  }

  const key = parsed.data.ENCRYPTION_MASTER_KEY;
  let keyBytes: Buffer;
  try {
    keyBytes = Buffer.from(key, 'base64');
  } catch {
    throw new Error('ENCRYPTION_MASTER_KEY must be a valid base64-encoded 32-byte key');
  }
  if (
    keyBytes.length !== 32 ||
    keyBytes.toString('base64') !== key ||
    /(replace|placeholder|example|weak)/i.test(key)
  ) {
    throw new Error('ENCRYPTION_MASTER_KEY must be a valid base64-encoded 32-byte key');
  }

  if (parsed.data.ENCRYPTION_PREVIOUS_KEYS_JSON) {
    try {
      const previous = JSON.parse(parsed.data.ENCRYPTION_PREVIOUS_KEYS_JSON) as unknown;
      if (!previous || typeof previous !== 'object' || Array.isArray(previous)) {
        throw new Error('invalid keyring');
      }
      for (const [version, encoded] of Object.entries(previous)) {
        if (!/^[1-9]\d*$/.test(version) || typeof encoded !== 'string') {
          throw new Error('invalid keyring entry');
        }
        const bytes = Buffer.from(encoded, 'base64');
        if (bytes.length !== 32 || bytes.toString('base64') !== encoded) {
          throw new Error('invalid keyring key');
        }
      }
    } catch {
      throw new Error(
        'ENCRYPTION_PREVIOUS_KEYS_JSON must be a JSON object of integer key versions to base64 32-byte keys',
      );
    }
  }

  readWebhookPayloadKeyring(
    parsed.data.OTA_WEBHOOK_PAYLOAD_KEY_VERSION,
    parsed.data.OTA_WEBHOOK_PAYLOAD_KEYS_JSON,
    parsed.data.ENCRYPTION_MASTER_KEY,
    parsed.data.ENCRYPTION_PREVIOUS_KEYS_JSON,
  );

  return parsed.data;
}

