import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { readStage3DatabaseTarget } from '../../src/ota/inbound/testing/inbound-worker.config';

/** Independent fixture setup. The worker role cannot create or update these rows. */
export async function provisionInboundWorkerFixture(adminDatabaseUrl: string) {
  const { databaseName, roleName, url } = readStage3DatabaseTarget(adminDatabaseUrl);
  const admin = new PrismaClient({ datasourceUrl: url.toString() });
  const password = randomBytes(32).toString('hex');
  const marker = randomBytes(32).toString('hex');
  const digest = createHash('sha256').update(marker).digest('hex');
  const scope = { tenantId: randomUUID(), propertyId: randomUUID(), accountId: randomUUID() };

  try {
    await admin.$transaction(async (tx) => {
      const [identity] = await tx.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`;
      if (identity.name !== databaseName) throw new Error('Unexpected Stage 3 fixture database');

      // Target and role are constrained identifiers and the generated password is hex.
      const [role] = await tx.$queryRaw<{ exists: boolean }[]>`SELECT EXISTS (
        SELECT 1 FROM pg_roles WHERE rolname = ${roleName}
      ) AS exists`;
      if (!role.exists) await tx.$executeRawUnsafe(`CREATE ROLE "${roleName}"`);
      await tx.$executeRawUnsafe(
        `ALTER ROLE "${roleName}" LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '${password}'`,
      );
      await tx.$executeRawUnsafe(`REVOKE ALL ON DATABASE "${databaseName}" FROM PUBLIC`);
      await tx.$executeRawUnsafe(`GRANT CONNECT ON DATABASE "${databaseName}" TO "${roleName}"`);
      await tx.$executeRaw`CREATE SCHEMA IF NOT EXISTS mint_inbound_fixture`;
      await tx.$executeRaw`CREATE TABLE IF NOT EXISTS mint_inbound_fixture.allowed_scopes (
        marker_digest text NOT NULL, tenant_id uuid NOT NULL, property_id uuid NOT NULL, account_id uuid NOT NULL,
        PRIMARY KEY (marker_digest, tenant_id, property_id, account_id)
      )`;
      await tx.$executeRawUnsafe(`GRANT USAGE ON SCHEMA mint_inbound_fixture TO "${roleName}"`);
      await tx.$executeRawUnsafe(`GRANT SELECT ON mint_inbound_fixture.allowed_scopes TO "${roleName}"`);
      await tx.$executeRaw`INSERT INTO mint_inbound_fixture.allowed_scopes
        VALUES (${digest}, ${scope.tenantId}::uuid, ${scope.propertyId}::uuid, ${scope.accountId}::uuid)`;
    });
  } catch {
    throw new Error('Stage 3 fixture provisioning failed');
  } finally {
    await admin.$disconnect();
  }

  url.username = roleName;
  url.password = password;
  return { databaseName, marker, scope, workerDatabaseUrl: url.toString() };
}
