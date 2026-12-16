import { spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { PrismaClient } from '@prisma/client';
import ts from 'typescript';
import { provisionInboundWorkerFixture } from './support/inbound-worker-fixture';

const apiDir = resolve(__dirname, '..');
const launcher = './src/ota/inbound/testing/ota-inbound-synthetic-worker.ts';
const validOptions = {
  NODE_ENV: 'test',
  MINT_OTA_INBOUND_MODE: 'synthetic',
  MINT_OTA_INBOUND_DATABASE_URL: 'postgresql://mint_ota_stage3_probe_6f2b8d41:synthetic@127.0.0.1:1/mint_ota_stage3_6f2b8d41',
  MINT_OTA_INBOUND_FIXTURE_MARKER: randomBytes(32).toString('hex'),
  MINT_OTA_INBOUND_FIXTURE_SCOPES_JSON: JSON.stringify([
    { tenantId: randomUUID(), propertyId: randomUUID(), accountId: randomUUID() },
  ]),
  MINT_OTA_INBOUND_PAYLOAD_KEY_VERSION: '1',
  MINT_OTA_INBOUND_PAYLOAD_KEYS_JSON: JSON.stringify([{ version: 1, key: randomBytes(32).toString('base64') }]),
};

type DotenvSimulation = 'unprotected' | 'module-import' | 'verified' | 'unapproved-scope' |
  'package-wrapper' | 'default-wrapper' | 'dotenv-wrapper' | 'unprotected-wrapper' | 'unsupported-graph' |
  'alt-package-exports' | 'alt-package-main' | 'alt-generated-exports' | 'alt-generated-imports' |
  'alt-generated-main' | 'ambiguous-manifest' | 'precached-package-wrapper' | 'precached-generated-wrapper' |
  'precached-realpath-wrapper' | 'symlink-verified' | 'bypass-generated-import' | 'bypass-index-import';

function launch(settings: NodeJS.ProcessEnv, forbidDatabase = true, simulation?: DotenvSimulation) {
  const guard = `
    const assert = require('node:assert/strict');
    const Module = require('node:module');
    const fs = require('node:fs');
    const path = require('node:path');
    const simulation = ${JSON.stringify(simulation ?? null)};
    const unprotected = simulation === 'unprotected' || simulation === 'unprotected-wrapper';
    const names = ['root', 'schema', 'wrapper'];
    const paths = Object.fromEntries(names.map(name => [name, path.resolve('virtual-dotenv', name + '.config')]));
    const reads = [];
    const wrappers = [];
    let packageManifest, packageDir, packageWrapper, generatedManifest, generatedDir, generatedWrapper, generatedEntry, libraryRuntime;
    let generatedRead = false, generatedExecuted = false, disconnected = false, probed = false, runtimeCalled = false;
    const symlinkMode = simulation === 'symlink-verified' || simulation === 'precached-realpath-wrapper';
    const symlinkPackageDir = path.join(process.cwd(), 'node_modules', '@prisma', 'client');
    if (symlinkMode) {
      const realPkgRequire = Module.createRequire(require.resolve('@prisma/client/package.json'));
      const realGeneratedDir = path.dirname(realPkgRequire.resolve('.prisma/client/package.json'));
      const originalResolveFilename = Module._resolveFilename;
      Module._resolveFilename = function (request, parent, isMain, options) {
        if (request === '@prisma/client/package.json') return path.join(symlinkPackageDir, 'package.json');
        if (request === '@prisma/client') return path.join(symlinkPackageDir, 'default.js');
        if (request === '@prisma/client/index') return path.join(symlinkPackageDir, 'index.js');
        if (request === '@prisma/client/runtime/library.js' || request === path.join(symlinkPackageDir, 'runtime', 'library.js')) {
          return path.join(symlinkPackageDir, 'runtime', 'library.js');
        }
        if (request === '.prisma/client/package.json') return path.join(realGeneratedDir, 'package.json');
        if (request === '.prisma/client/default') return path.join(realGeneratedDir, 'default.js');
        if (request === '.prisma/client') return path.join(realGeneratedDir, 'index.js');
        return originalResolveFilename.call(this, request, parent, isMain, options);
      };
    }
    if (simulation) {
      packageManifest = require.resolve('@prisma/client/package.json');
      packageDir = path.dirname(packageManifest);
      packageWrapper = require.resolve('@prisma/client');
      const packageRequire = Module.createRequire(packageManifest);
      generatedManifest = packageRequire.resolve('.prisma/client/package.json');
      generatedDir = path.dirname(generatedManifest);
      const generatedRequire = Module.createRequire(generatedManifest);
      generatedWrapper = generatedRequire.resolve('./default.js');
      generatedEntry = generatedRequire.resolve('#main-entry-point');
      libraryRuntime = packageRequire.resolve('@prisma/client/runtime/library.js');
    }

    function simulateManifest(file, raw) {
      if (file === packageManifest) {
        const pkg = JSON.parse(raw);
        if (simulation === 'alt-package-exports') pkg.exports['.'].require.node = './alt-default.js';
        if (simulation === 'alt-package-main') pkg.main = 'alt-main.js';
        if (simulation === 'ambiguous-manifest') pkg.exports['.'] = './default.js';
        return JSON.stringify(pkg);
      }
      if (file === generatedManifest) {
        const pkg = JSON.parse(raw);
        if (simulation === 'alt-generated-exports') pkg.exports['.'].require.node = './alt-index.js';
        if (simulation === 'alt-generated-imports') pkg.imports['#main-entry-point'].require.node = './alt-entry.js';
        if (simulation === 'alt-generated-main') pkg.main = 'alt-main.js';
        return JSON.stringify(pkg);
      }
      return raw;
    }

    function simulateMetadata(source) {
      const metadata = /"relativeEnvPaths"\\s*:\\s*\\{[^}]*\\}/;
      assert.match(source, metadata);
      const modified = source.replace(metadata, '"relativeEnvPaths": ' + JSON.stringify({
        rootEnvPath: paths.root, schemaEnvPath: paths.schema,
      }));
      return simulation === 'unsupported-graph' ? modified + '\\nrequire("dotenv/config");' : modified;
    }

    const originalLoad = Module._load;
    Module._load = function (name, parent, isMain) {
      const normalized = name.replaceAll('\\\\', '/');
      if (/^(bullmq|ioredis|redis)(\\/|$)|\\/queue\\/|\\/ota-worker(?:\\.|$)|\\/ota\\.module$|\\/adapters\\/providers(?:\\/|$)/.test(normalized)
          || (${forbidDatabase} && /(?:^|\\/)(?:@prisma\\/client|\\.prisma\\/client|@nestjs\\/)/.test(normalized))
          || (simulation && simulation !== 'module-import' && !probed && normalized.startsWith('@nestjs/'))) {
        throw new Error('Forbidden inbound worker dependency');
      }
      const loaded = originalLoad.call(this, name, parent, isMain);
      if (simulation && !unprotected && Module._resolveFilename(name, parent, isMain) === libraryRuntime) {
        return { ...loaded, getPrismaClient(config) {
          runtimeCalled = true;
          assert.equal(config.relativeEnvPaths, undefined);
          assert.equal(config.injectableEdgeEnv, undefined);
          const Client = loaded.getPrismaClient(config);
          Client.prototype.$transaction = async function (probe) {
            const executed = [];
            const result = await probe({
              $executeRaw: async (strings) => { executed.push(strings[0]); },
              $queryRaw: async (strings) => strings[0].includes('current_database()') ? [{
                db: 'mint_ota_stage3_6f2b8d41', role: 'mint_ota_stage3_probe_6f2b8d41',
                sessionRole: 'mint_ota_stage3_probe_6f2b8d41', restricted: true,
                readOnly: executed[0] === 'SET TRANSACTION READ ONLY',
              }] : [{ markerExists: true, approvedCount: simulation === 'unapproved-scope' ? 0 : 1 }],
            });
            probed = true;
            if (simulation === 'bypass-generated-import') {
              assert.throws(() => require(generatedWrapper), /Blocked unisolated Prisma module load/);
              assert.throws(() => require(path.join(packageDir, 'edge.js')), /Blocked unisolated Prisma module load/);
            }
            if (simulation === 'bypass-index-import') {
              const indexExports = require('@prisma/client/index');
              assert.equal(indexExports.PrismaClient, undefined);
              assert.ok(indexExports.OtaMappingStatus);
              assert.ok(indexExports.OtaProviderCode);
            }
            return result;
          };
          Client.prototype.$disconnect = async function () { disconnected = true; };
          return Client;
        } };
      }
      return loaded;
    };
    for (const method of ['readFileSync', 'existsSync']) {
      const original = fs[method];
      fs[method] = function (file, ...args) {
        const virtual = simulation && names.find(name => paths[name] === file);
        if (virtual) {
          reads.push(method + ':' + virtual);
          return method === 'existsSync' ? true : Buffer.from('STAGE3_DOTENV_' + virtual + '=fixture');
        }
        if (typeof file === 'string' && /(?:^|[\\\\/])\\.env(?:\\.|$)/.test(file)) {
          throw new Error('The synthetic worker attempted to read a dotenv file');
        }
        if (simulation && method === 'readFileSync' && (file === packageManifest || file === generatedManifest)) {
          return simulateManifest(file, original.call(this, file, 'utf8'));
        }
        if (simulation && method === 'readFileSync' && file === generatedEntry) {
          generatedRead = true;
          return simulateMetadata(original.call(this, file, 'utf8'));
        }
        return original.call(this, file, ...args);
      };
    }
    if (simulation) {
      if (simulation === 'precached-package-wrapper') {
        const cached = new Module(packageWrapper);
        cached.loaded = true;
        require.cache[packageWrapper] = cached;
      }
      if (simulation === 'precached-generated-wrapper') {
        const cached = new Module(generatedWrapper);
        cached.loaded = true;
        require.cache[generatedWrapper] = cached;
      }
      if (simulation === 'precached-realpath-wrapper') {
        const realWrapper = fs.realpathSync(packageWrapper);
        const cached = new Module(realWrapper);
        cached.loaded = true;
        require.cache[realWrapper] = cached;
      }
      // The control executes Prisma's real generated code. For worker startup,
      // record any executed wrapper or generated module, even if it has no dotenv hook.
      const originalCompile = Module.prototype._compile;
      Module.prototype._compile = function (source, filename) {
        const inPackageWrapper = packageDir && filename.startsWith(packageDir + path.sep) &&
          !filename.startsWith(path.join(packageDir, 'runtime') + path.sep);
        const inGeneratedDir = generatedDir && filename.startsWith(generatedDir + path.sep) && filename !== generatedEntry;
        if (filename === packageWrapper || filename === generatedWrapper || inPackageWrapper || inGeneratedDir) {
          wrappers.push(filename);
          if (simulation === 'package-wrapper' && filename === packageWrapper ||
              simulation === 'default-wrapper' && filename === generatedWrapper) {
            source = 'throw new Error("Alternate wrapper executed");\\n' + source;
          }
          if (simulation === 'dotenv-wrapper' || simulation === 'unprotected-wrapper') {
            const file = JSON.stringify(paths.wrapper);
            source = 'if (require("fs").existsSync(' + file + ')) require("fs").readFileSync(' + file + ');\\n' + source;
          }
        }
        if (filename === generatedEntry) {
          generatedExecuted = true;
          source = simulateMetadata(source);
        }
        return originalCompile.call(this, source, filename);
      };
      const failClosedSimulations = [
        'unsupported-graph', 'module-import', 'alt-package-exports', 'alt-package-main',
        'alt-generated-exports', 'alt-generated-imports', 'alt-generated-main', 'ambiguous-manifest',
        'precached-package-wrapper', 'precached-generated-wrapper', 'precached-realpath-wrapper',
      ];
      const noGeneratedReadSimulations = [
        'module-import', 'alt-package-exports', 'alt-package-main', 'alt-generated-exports',
        'alt-generated-imports', 'alt-generated-main', 'ambiguous-manifest',
        'precached-package-wrapper', 'precached-generated-wrapper', 'precached-realpath-wrapper',
      ];
      process.on('exit', () => {
        if (unprotected) {
          assert(generatedExecuted);
          assert.deepStrictEqual(wrappers, [packageWrapper, generatedWrapper]);
          for (const name of ['root', 'schema']) assert(reads.includes('readFileSync:' + name));
          if (simulation === 'unprotected-wrapper') assert.equal(reads.filter(read => read === 'readFileSync:wrapper').length, 2);
        } else {
          assert.equal(generatedExecuted, false);
          assert.deepStrictEqual(wrappers, []);
          assert.deepStrictEqual(reads, []);
          for (const name of names) assert.equal(process.env['STAGE3_DOTENV_' + name], undefined);
          assert.equal(generatedRead, !noGeneratedReadSimulations.includes(simulation));
          const expectClient = !failClosedSimulations.includes(simulation);
          assert.equal(runtimeCalled, expectClient);
          assert.equal(disconnected, expectClient);
        }
      });
    }
    if (unprotected) {
      const { PrismaClient } = require('@prisma/client');
      for (const name of ['root', 'schema']) assert(reads.includes('readFileSync:' + name));
      const importReads = reads.length;
      new PrismaClient();
      assert(reads.length > importReads, 'Prisma construction must also exercise dotenv loading');
      process.stdout.write('Generated Prisma loads configured dotenv sources\\n');
    } else if (simulation === 'module-import') {
      require('./src/ota/inbound/testing/synthetic-inbound-worker.module');
    } else {
      require(${JSON.stringify(launcher)});
    }
  `;
  const os = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    ['PATH', 'SYSTEMROOT', 'WINDIR', 'TEMP', 'TMP', 'HOME', 'USERPROFILE'].includes(name.toUpperCase()),
  ));
  const result = spawnSync(process.execPath, ['-r', 'ts-node/register/transpile-only', '-e', guard], {
    cwd: apiDir, encoding: 'utf8', timeout: 12000, env: {
      ...os,
      // The bootstrap must ignore ordinary API and Redis configuration.
      DATABASE_URL: 'postgresql://unused:unused@127.0.0.1:1/mint_ota_db',
      REDIS_HOST: '127.0.0.1', REDIS_PORT: '1',
      OTA_WEBHOOK_PAYLOAD_KEY_VERSION: 'invalid', ENCRYPTION_PREVIOUS_KEYS_JSON: 'invalid',
      ...settings,
    },
  });
  if (result.error) throw result.error;
  return { status: result.status, stdout: result.stdout.trim(), stderr: result.stderr.trim() };
}

const refusal = (check: string) => ({
  status: 1, stdout: '', stderr: `Synthetic inbound worker refused startup (${check})`,
});

describe('Stage 3A inbound worker activation before database initialization', () => {
  it('exits disabled by default even when the general API configuration is present', () => {
    expect(launch({ NODE_ENV: 'test' })).toEqual({
      status: 0, stdout: 'Synthetic inbound worker disabled', stderr: '',
    });
  });

  it.each([
    ['MINT_OTA_INBOUND_MODE', undefined, 'OPT_IN_REQUIRED'],
    ['MINT_OTA_INBOUND_MODE', 'true', 'MODE'],
    ['NODE_ENV', 'production', 'NODE_ENV'],
    ['NODE_ENV', undefined, 'NODE_ENV'],
    ['MINT_OTA_INBOUND_DATABASE_URL', undefined, 'DATABASE_URL'],
    ['MINT_OTA_INBOUND_DATABASE_URL', 'postgresql://probe:secret@192.0.2.11:5432/mint_ota_stage3_6f2b8d41', 'DATABASE_URL'],
    ['MINT_OTA_INBOUND_DATABASE_URL', 'postgresql://probe:secret@127.0.0.1:5432/mint_ota_db', 'DATABASE_URL'],
    ['MINT_OTA_INBOUND_DATABASE_URL', 'postgresql://probe:secret@127.0.0.1:5432/mint_ota_stage3_production', 'DATABASE_URL'],
    ['MINT_OTA_INBOUND_DATABASE_URL', 'postgresql://probe:secret@127.0.0.1:5432/mint_ota_stage3_6f2b8d41?host=%2Ftmp', 'DATABASE_URL'],
    ['MINT_OTA_INBOUND_DATABASE_URL', 'postgresql://admin:secret@127.0.0.1:5432/mint_ota_stage3_6f2b8d41', 'DATABASE_ROLE'],
    ['MINT_OTA_INBOUND_FIXTURE_MARKER', undefined, 'FIXTURE_MARKER'],
    ['MINT_OTA_INBOUND_FIXTURE_MARKER', 'incorrect-format', 'FIXTURE_MARKER'],
    ['MINT_OTA_INBOUND_FIXTURE_SCOPES_JSON', undefined, 'FIXTURE_SCOPES'],
    ['MINT_OTA_INBOUND_FIXTURE_SCOPES_JSON', '[]', 'FIXTURE_SCOPES'],
    ['MINT_OTA_INBOUND_FIXTURE_SCOPES_JSON', '[{"tenantId":"invalid"}]', 'FIXTURE_SCOPES'],
    ['MINT_OTA_INBOUND_PAYLOAD_KEYS_JSON', 'invalid-keyring', 'PAYLOAD_KEYRING'],
  ])('rejects invalid activation without importing Prisma (%s, case %#)', (setting, value, check) => {
    expect(launch({ ...validOptions, [setting]: value })).toEqual(refusal(check));
  });

  it('excludes the process entrypoint and its bootstrap module from the production build inputs', () => {
    const configPath = resolve(apiDir, 'tsconfig.build.json');
    const { config, error } = ts.readConfigFile(configPath, ts.sys.readFile);
    expect(error).toBeUndefined();
    const parsed = ts.parseJsonConfigFileContent(config, ts.sys, apiDir);
    expect(parsed.errors).toEqual([]);
    const sources = parsed.fileNames.map((file) => file.replaceAll('\\', '/'));
    expect(sources.some((file) => file.includes('/ota/inbound/testing/'))).toBe(false);
    expect(sources.some((file) => file.endsWith('/src/ota-worker.ts'))).toBe(true);
  });

  it('reproduces the generated Prisma dotenv load without the worker isolation', () => {
    expect(launch(validOptions, false, 'unprotected')).toEqual({
      status: 0, stdout: 'Generated Prisma loads configured dotenv sources', stderr: '',
    });
  });

  it('boots with generated root and schema dotenv paths without looking up either source', () => {
    expect(launch(validOptions, false, 'verified')).toEqual({
      status: 0, stdout: 'Synthetic inbound worker startup verified', stderr: '',
    });
  });

  it('can import the Nest module definition without loading the generated Prisma client', () => {
    expect(launch(validOptions, false, 'module-import')).toEqual({ status: 0, stdout: '', stderr: '' });
  });

  it('disconnects and refuses to import Nest when the fixture probe rejects the requested scope', () => {
    expect(launch(validOptions, false, 'unapproved-scope')).toEqual(refusal('FIXTURE_SCOPES'));
  });

  it.each(['package-wrapper', 'default-wrapper', 'dotenv-wrapper'] as const)(
    'starts without executing an alternate generated wrapper (%s)', (simulation) => {
      expect(launch(validOptions, false, simulation)).toEqual({
        status: 0, stdout: 'Synthetic inbound worker startup verified', stderr: '',
      });
    },
  );

  it('reproduces an unprotected wrapper reading dotenv before it delegates', () => {
    expect(launch(validOptions, false, 'unprotected-wrapper')).toEqual({
      status: 0, stdout: 'Generated Prisma loads configured dotenv sources', stderr: '',
    });
  });

  it('refuses an unexpected generated import graph without executing the runtime or generated modules', () => {
    expect(launch(validOptions, false, 'unsupported-graph')).toEqual(refusal('STARTUP'));
  });

  it.each([
    'alt-package-exports',
    'alt-package-main',
    'alt-generated-exports',
    'alt-generated-imports',
    'alt-generated-main',
    'ambiguous-manifest',
    'precached-package-wrapper',
    'precached-generated-wrapper',
  ] as const)('fails closed on %s without executing wrappers, generated code, or runtime', (simulation) => {
    expect(launch(validOptions, false, simulation)).toEqual(refusal('STARTUP'));
  });

  it('blocks later worker imports from loading unisolated generated or edge Prisma entrypoints', () => {
    expect(launch(validOptions, false, 'bypass-generated-import')).toEqual({
      status: 0, stdout: 'Synthetic inbound worker startup verified', stderr: '',
    });
  });

  it('seals @prisma/client/index to the validated enums without executing the package wrapper', () => {
    expect(launch(validOptions, false, 'bypass-index-import')).toEqual({
      status: 0, stdout: 'Synthetic inbound worker startup verified', stderr: '',
    });
  });

  it('boots cleanly when @prisma/client resolves through a symlinked path', () => {
    expect(launch(validOptions, false, 'symlink-verified')).toEqual({
      status: 0, stdout: 'Synthetic inbound worker startup verified', stderr: '',
    });
  });

  it('fails closed when a symlinked wrapper resolves to a precached realpath', () => {
    expect(launch(validOptions, false, 'precached-realpath-wrapper')).toEqual(refusal('STARTUP'));
  });
});

const adminUrl = process.env.MINT_OTA_STAGE3_TEST_ADMIN_DATABASE_URL;
const describePostgres = adminUrl ? describe : describe.skip;

describePostgres('Stage 3A synthetic process with an isolated PostgreSQL fixture', () => {
  let fixture: Awaited<ReturnType<typeof provisionInboundWorkerFixture>>;
  let options: typeof validOptions;

  beforeAll(async () => {
    fixture = await provisionInboundWorkerFixture(adminUrl!);
    options = {
      ...validOptions,
      MINT_OTA_INBOUND_DATABASE_URL: fixture.workerDatabaseUrl,
      MINT_OTA_INBOUND_FIXTURE_MARKER: fixture.marker,
      MINT_OTA_INBOUND_FIXTURE_SCOPES_JSON: JSON.stringify([fixture.scope]),
    };
  });

  it('opens the real restricted connection and verifies startup without Redis, adapters, or dotenv', () => {
    expect(launch({ ...options, DEBUG: 'prisma:*', RUST_LOG: 'debug', PRISMA_LOG_QUERIES: 'true' }, false)).toEqual({
      status: 0, stdout: 'Synthetic inbound worker startup verified', stderr: '',
    });
  });

  it('rejects a marker that was never provisioned by the fixture', () => {
    expect(launch({ ...options, MINT_OTA_INBOUND_FIXTURE_MARKER: randomBytes(32).toString('hex') }, false))
      .toEqual(refusal('FIXTURE_MARKER'));
  });

  it.each(['tenantId', 'propertyId', 'accountId'] as const)(
    'rejects a valid marker paired with a different %s', (field) => {
      const scope = { ...fixture.scope, [field]: randomUUID() };
      expect(launch({ ...options, MINT_OTA_INBOUND_FIXTURE_SCOPES_JSON: JSON.stringify([scope]) }, false))
        .toEqual(refusal('FIXTURE_SCOPES'));
    },
  );

  it('grants the worker read access to fixture scopes and no application write privileges', async () => {
    const worker = new PrismaClient({ datasourceUrl: fixture.workerDatabaseUrl });
    try {
      const [row] = await worker.$queryRaw<{ markerReadable: boolean; markerWritable: boolean; writableTables: number }[]>`
        SELECT has_table_privilege('mint_inbound_fixture.allowed_scopes', 'SELECT') AS "markerReadable",
               has_table_privilege('mint_inbound_fixture.allowed_scopes', 'INSERT,UPDATE,DELETE,TRUNCATE') AS "markerWritable",
               (SELECT count(*)::int FROM pg_tables WHERE schemaname = 'public'
                AND has_table_privilege(format('%I.%I', schemaname, tablename), 'INSERT,UPDATE,DELETE,TRUNCATE')) AS "writableTables"
      `;
      expect(row).toEqual({ markerReadable: true, markerWritable: false, writableTables: 0 });
    } finally {
      await worker.$disconnect();
    }
  });
});
