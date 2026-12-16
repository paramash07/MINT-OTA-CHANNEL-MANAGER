import { readFileSync, realpathSync } from 'node:fs';
import { createRequire, Module } from 'node:module';
import { dirname, join, sep } from 'node:path';
import type { PrismaClient } from '@prisma/client';
import type { GetPrismaClientConfig, RuntimeDataModel } from '@prisma/client/runtime/library';
import ts from 'typescript';

const libraryRuntime = '@prisma/client/runtime/library.js';
let isolatedClient: typeof PrismaClient | undefined;
let boundaryInstalled = false;
const allowedPackageDirectories = new Set<string>();
const allowedGeneratedDirectories = new Set<string>();
const allowedPrismaFiles = new Set<string>();
const sealedEnumModules = new Map<string, NodeModule>();

interface PrismaRuntime {
  getPrismaClient(config: GetPrismaClientConfig): typeof PrismaClient;
}

interface PackageManifest {
  version?: unknown;
  main?: unknown;
  exports?: Record<string, unknown>;
  imports?: Record<string, unknown>;
}

function unsupported(): never {
  throw new Error('Unsupported generated Prisma client for the isolated inbound worker');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function readJsonManifest(filePath: string): PackageManifest {
  const parsed: unknown = JSON.parse(readFileSync(filePath, 'utf8'));
  if (!isRecord(parsed)) unsupported();
  return parsed as PackageManifest;
}

function assertPackageManifest(manifest: PackageManifest): string {
  if (typeof manifest.version !== 'string' || !/^6\.\d+\.\d+$/.test(manifest.version)) unsupported();
  if (manifest.main !== 'default.js') unsupported();
  const rootExport = manifest.exports?.['.'];
  const indexExport = manifest.exports?.['./index'];
  const runtimeExport = manifest.exports?.['./runtime/library'];
  if (!isRecord(rootExport) || !isRecord(rootExport.require) || !isRecord(rootExport.import)) unsupported();
  if (rootExport.require.node !== './default.js' || rootExport.import.node !== './default.js' ||
      rootExport.default !== './default.js') {
    unsupported();
  }
  if (!isRecord(indexExport) || indexExport.require !== './index.js' || indexExport.import !== './index.js' ||
      indexExport.default !== './index.js') {
    unsupported();
  }
  if (!isRecord(runtimeExport) || runtimeExport.require !== './runtime/library.js') unsupported();
  return manifest.version;
}

function assertGeneratedManifest(manifest: PackageManifest, expectedVersion: string): void {
  if (manifest.version !== expectedVersion || manifest.main !== 'index.js') unsupported();
  const rootExport = manifest.exports?.['.'];
  const clientExport = manifest.exports?.['./client'];
  const indexExport = manifest.exports?.['./index'];
  const mainEntryImport = manifest.imports?.['#main-entry-point'];
  for (const target of [rootExport, clientExport, mainEntryImport]) {
    if (!isRecord(target) || !isRecord(target.require) || !isRecord(target.import)) unsupported();
    if (target.require.node !== './index.js' || target.require.default !== './index.js' ||
        target.import.node !== './index.js' || target.import.default !== './index.js' ||
        target.default !== './index.js') {
      unsupported();
    }
  }
  if (!isRecord(indexExport) || indexExport.require !== './index.js' || indexExport.import !== './index.js' ||
      indexExport.default !== './index.js') {
    unsupported();
  }
}

function isWithinDirectory(filePath: string, directory: string): boolean {
  return filePath === directory || filePath.startsWith(`${directory}${sep}`);
}

function installIsolationBoundary(): void {
  if (boundaryInstalled) return;
  const moduleApi = Module as typeof Module & {
    _load(request: string, parent: NodeModule | undefined, isMain: boolean): unknown;
    _resolveFilename(request: string, parent: NodeModule | undefined, isMain: boolean): string;
  };
  const previousLoad = moduleApi._load;
  moduleApi._load = function (request: string, parent: NodeModule | undefined, isMain: boolean): unknown {
    let resolved: string | undefined;
    try {
      resolved = moduleApi._resolveFilename(request, parent, isMain);
    } catch {
      return previousLoad.call(this, request, parent, isMain);
    }
    const sealed = sealedEnumModules.get(resolved);
    if (sealed) return sealed.exports;
    const inPackageDir = [...allowedPackageDirectories].some((dir) => isWithinDirectory(resolved, dir));
    const inGeneratedDir = [...allowedGeneratedDirectories].some((dir) => isWithinDirectory(resolved, dir));
    if ((inPackageDir || inGeneratedDir) && !allowedPrismaFiles.has(resolved)) {
      throw new Error('Blocked unisolated Prisma module load in inbound worker');
    }
    return previousLoad.call(this, request, parent, isMain);
  };
  boundaryInstalled = true;
}

function readGeneratedMetadata(entry: string, installedVersion: string) {
  const source = ts.createSourceFile(entry, readFileSync(entry, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const imports: string[] = [];
  function inspect(node: ts.Node): void {
    if (ts.isImportDeclaration(node) || ts.isImportEqualsDeclaration(node) ||
        (ts.isExportDeclaration(node) && node.moduleSpecifier) || node.kind === ts.SyntaxKind.ImportKeyword) unsupported();
    if (ts.isIdentifier(node) && node.text === 'require') {
      const call = node.parent;
      if (!ts.isCallExpression(call) || call.expression !== node || call.arguments.length !== 1 ||
          !ts.isStringLiteral(call.arguments[0])) unsupported();
      imports.push(call.arguments[0].text);
    }
    ts.forEachChild(node, inspect);
  }
  inspect(source);
  if (JSON.stringify(imports) !== JSON.stringify([libraryRuntime, 'path', 'fs', libraryRuntime])) unsupported();

  const configs: ts.ObjectLiteralExpression[] = [];
  const models: string[] = [];
  for (const statement of source.statements) {
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name) && declaration.name.text === 'config') {
          if (!declaration.initializer || !ts.isObjectLiteralExpression(declaration.initializer)) unsupported();
          configs.push(declaration.initializer);
        }
      }
    }
    if (ts.isExpressionStatement(statement) && ts.isBinaryExpression(statement.expression)) {
      const { left, right, operatorToken } = statement.expression;
      if (left.getText(source) === 'config.runtimeDataModel') {
        if (operatorToken.kind !== ts.SyntaxKind.EqualsToken || !ts.isCallExpression(right) ||
            right.expression.getText(source) !== 'JSON.parse' || right.arguments.length !== 1 ||
            !ts.isStringLiteral(right.arguments[0])) unsupported();
        models.push(right.arguments[0].text);
      }
    }
  }
  if (configs.length !== 1 || models.length !== 1) unsupported();

  const config = JSON.parse(configs[0].getText(source)) as GetPrismaClientConfig;
  const model = JSON.parse(models[0]) as RuntimeDataModel;
  if (!/^6\.\d+\.\d+$/.test(installedVersion) || config.clientVersion !== installedVersion ||
      config.generator?.provider.value !== 'prisma-client-js' || config.generator.config.engineType !== 'library' ||
      config.generator.previewFeatures.length !== 0 || config.activeProvider !== 'postgresql' || !config.copyEngine ||
      JSON.stringify(config.datasourceNames) !== '["db"]' || typeof config.inlineSchema !== 'string' ||
      !/^[a-f0-9]{40}$/.test(config.engineVersion) || !/^[a-f0-9]{64}$/.test(config.inlineSchemaHash) ||
      !model.models || !model.enums || !model.types) unsupported();
  return { config, model };
}

export function createInboundPrismaClient(databaseUrl: string): PrismaClient {
  const workerRequire = createRequire(__filename);
  const packageManifest = workerRequire.resolve('@prisma/client/package.json');
  const packageDirectory = dirname(packageManifest);
  const packageRequire = createRequire(packageManifest);
  const generatedManifest = packageRequire.resolve('.prisma/client/package.json');
  const generatedDirectory = dirname(generatedManifest);

  const packageJson = readJsonManifest(packageManifest);
  const version = assertPackageManifest(packageJson);
  const generatedPackage = readJsonManifest(generatedManifest);
  assertGeneratedManifest(generatedPackage, version);

  const clientEntry = workerRequire.resolve('@prisma/client');
  const clientIndexEntry = workerRequire.resolve('@prisma/client/index');
  const generatedDefaultEntry = packageRequire.resolve('.prisma/client/default');
  const generatedEntry = packageRequire.resolve('.prisma/client');
  const runtimeLibraryEntry = join(packageDirectory, 'runtime', 'library.js');

  if (clientEntry !== join(packageDirectory, 'default.js') ||
      clientIndexEntry !== join(packageDirectory, 'index.js') ||
      generatedDefaultEntry !== join(generatedDirectory, 'default.js') ||
      generatedEntry !== join(generatedDirectory, 'index.js')) {
    unsupported();
  }

  const candidateCachePaths = [
    clientEntry,
    clientIndexEntry,
    generatedDefaultEntry,
    generatedEntry,
    join(generatedDirectory, 'client.js'),
    join(generatedDirectory, 'edge.js'),
    join(generatedDirectory, 'wasm.js'),
    join(packageDirectory, 'edge.js'),
    join(packageDirectory, 'wasm.js'),
  ];
  for (const candidate of candidateCachePaths) {
    if (workerRequire.cache[candidate]) {
      throw new Error('Prisma must first be loaded by the isolated inbound worker');
    }
    let real: string;
    try {
      real = realpathSync(candidate);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw error;
    }
    if (workerRequire.cache[real]) {
      throw new Error('Prisma must first be loaded by the isolated inbound worker');
    }
  }

  // The generated source is data only. Neither wrapper nor generated entrypoint
  // is evaluated, so their dotenv hooks cannot run.
  const { config, model } = readGeneratedMetadata(generatedEntry, version);
  const enums = Object.fromEntries(['OtaMappingStatus', 'OtaProviderCode'].map((name) => {
    const values = model.enums[name]?.values;
    if (!Array.isArray(values) || !values.length || values.some((value) => typeof value.name !== 'string')) unsupported();
    return [name, Object.freeze(Object.fromEntries(values.map(({ name: value }) => [value, value])))];
  }));

  allowedPackageDirectories.add(packageDirectory);
  allowedPackageDirectories.add(realpathSync(packageDirectory));
  allowedGeneratedDirectories.add(generatedDirectory);
  allowedGeneratedDirectories.add(realpathSync(generatedDirectory));
  allowedPrismaFiles.add(runtimeLibraryEntry);
  allowedPrismaFiles.add(realpathSync(runtimeLibraryEntry));

  // The snapshot schema imports enums by the bare package name. Supply only
  // those exports from the validated data, without loading the package wrapper,
  // and block any other imports into @prisma/client or .prisma/client.
  const frozenEnums = Object.freeze(enums);
  for (const entryPath of [clientEntry, clientIndexEntry]) {
    const enumModule = new Module(entryPath);
    enumModule.exports = frozenEnums;
    enumModule.loaded = true;
    workerRequire.cache[entryPath] = enumModule;
    sealedEnumModules.set(entryPath, enumModule);
    const realEntry = realpathSync(entryPath);
    workerRequire.cache[realEntry] = enumModule;
    sealedEnumModules.set(realEntry, enumModule);
  }
  installIsolationBoundary();

  const runtime = packageRequire(runtimeLibraryEntry) as PrismaRuntime;
  if (typeof runtime.getPrismaClient !== 'function') unsupported();
  const Client = runtime.getPrismaClient({
    dirname: dirname(generatedEntry), relativePath: '.', runtimeDataModel: model,
    clientVersion: config.clientVersion, engineVersion: config.engineVersion,
    activeProvider: 'postgresql', datasourceNames: ['db'], copyEngine: true,
    inlineSchema: config.inlineSchema, inlineSchemaHash: config.inlineSchemaHash,
    inlineDatasources: { db: { url: { fromEnvVar: null, value: databaseUrl } } },
  });
  const prisma = new Client({ datasourceUrl: databaseUrl });

  isolatedClient = Client;
  return prisma;
}

export function getIsolatedPrismaClient(): typeof PrismaClient {
  if (!isolatedClient) throw new Error('Isolated inbound Prisma client has not been initialized');
  return isolatedClient;
}
