import { readFileSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

const envPath = new URL('../.env', import.meta.url);

if (existsSync(envPath) && !process.env.DATABASE_URL) {
  const lines = readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const match = line.match(/^([A-Z][A-Z0-9_]*)=(.*)$/);
    if (!match) continue;
    const value = match[2].trim();
    process.env[match[1]] = value.replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1');
  }
}

if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL is required in the root .env file');
  process.exit(1);
}

const apiDir = resolve(process.cwd(), 'apps/api');
const prismaCli = resolve(apiDir, 'node_modules/prisma/build/index.js');

if (!existsSync(prismaCli)) {
  console.error(`Prisma CLI not found at ${prismaCli}`);
  process.exit(1);
}

const result = spawnSync(
  process.execPath,
  [prismaCli, ...process.argv.slice(2)],
  {
    cwd: apiDir,
    stdio: 'inherit',
    env: process.env,
  },
);

process.exit(result.status ?? 1);
