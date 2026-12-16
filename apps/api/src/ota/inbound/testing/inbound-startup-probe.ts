import { createHash } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { InboundWorkerConfig, InboundWorkerStartupError } from './inbound-worker.config';

export async function verifyInboundWorkerFixture(prisma: PrismaClient, config: InboundWorkerConfig): Promise<void> {
  try {
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SET TRANSACTION READ ONLY`;
      await tx.$executeRaw`SET LOCAL search_path = pg_catalog`;
      await tx.$executeRaw`SET LOCAL statement_timeout = '3s'`;
      const [identity] = await tx.$queryRaw<{
        db: string; role: string; sessionRole: string; restricted: boolean; readOnly: boolean;
      }[]>`
        SELECT current_database() AS db, current_user::text AS role, session_user::text AS "sessionRole",
               current_setting('transaction_read_only') = 'on' AS "readOnly",
               NOT (r.rolsuper OR r.rolinherit OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication OR r.rolbypassrls)
                 AND NOT EXISTS (SELECT 1 FROM pg_auth_members WHERE member = r.oid)
                 AND NOT has_database_privilege(current_database(), 'CREATE,TEMPORARY')
                 AND NOT EXISTS (
                   SELECT 1 FROM pg_namespace n
                   WHERE n.nspname IN ('public', 'mint_inbound_fixture') AND has_schema_privilege(n.oid, 'CREATE')
                 )
                 AND NOT EXISTS (
                   SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                   WHERE n.nspname IN ('public', 'mint_inbound_fixture') AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
                     AND (has_table_privilege(c.oid, 'INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER')
                       OR has_any_column_privilege(c.oid, 'INSERT,UPDATE'))
                 ) AS restricted
        FROM pg_roles r WHERE r.rolname = current_user
      `;
      if (identity?.db !== config.databaseName || !identity.readOnly) {
        throw new InboundWorkerStartupError('DATABASE_IDENTITY');
      }
      if (identity.role !== config.roleName || identity.sessionRole !== config.roleName || !identity.restricted) {
        throw new InboundWorkerStartupError('DATABASE_ROLE');
      }

      const markerDigest = createHash('sha256').update(config.marker).digest('hex');
      const [fixture] = await tx.$queryRaw<{ markerExists: boolean; approvedCount: number }[]>`
        SELECT EXISTS (
                 SELECT 1 FROM mint_inbound_fixture.allowed_scopes WHERE marker_digest = ${markerDigest}
               ) AS "markerExists",
               (
                 SELECT count(*)::int
                 FROM jsonb_to_recordset(${JSON.stringify(config.scopes)}::jsonb)
                   AS s("tenantId" uuid, "propertyId" uuid, "accountId" uuid)
                 JOIN mint_inbound_fixture.allowed_scopes f
                   ON f.tenant_id = s."tenantId" AND f.property_id = s."propertyId" AND f.account_id = s."accountId"
                 WHERE f.marker_digest = ${markerDigest}
               ) AS "approvedCount"
      `;
      if (!fixture.markerExists) throw new InboundWorkerStartupError('FIXTURE_MARKER');
      if (fixture.approvedCount !== config.scopes.length) throw new InboundWorkerStartupError('FIXTURE_SCOPES');
    }, { maxWait: 3000, timeout: 8000 });
  } catch (error) {
    if (error instanceof InboundWorkerStartupError) throw error;
    throw new InboundWorkerStartupError('FIXTURE_PROBE');
  }
}
