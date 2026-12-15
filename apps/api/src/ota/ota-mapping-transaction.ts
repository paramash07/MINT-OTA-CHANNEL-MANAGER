import { HttpStatus, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { lockScopedOtaAccount } from './ota-account-lock';
import { OtaAccountScope } from './ota-credential-access.service';

export async function lockOtaMappingParents(
  tx: Prisma.TransactionClient, { tenantId, propertyId }: Pick<OtaAccountScope, 'tenantId' | 'propertyId'>,
): Promise<void> {
  // Parent deletes lock the tenant or property before cascading to accounts.
  // Match that order and take the same row-lock mode an insert's FK check needs.
  const [tenant] = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "tenants" WHERE id = ${tenantId}::uuid FOR KEY SHARE NOWAIT
  `;
  if (!tenant) throw new NotFoundException('Property not found');
  const [property] = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "properties" WHERE "tenantId" = ${tenantId}::uuid AND id = ${propertyId}::uuid FOR KEY SHARE NOWAIT
  `;
  if (!property) throw new NotFoundException('Property not found');
}

export async function lockOtaMappingScope(tx: Prisma.TransactionClient, scope: OtaAccountScope): Promise<void> {
  await lockOtaMappingParents(tx, scope);
  if (!await lockScopedOtaAccount(tx, scope)) throw new NotFoundException('OTA account not found');
}

export async function runOtaMappingTransaction<T>(
  prisma: PrismaService, write: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  try {
    return await prisma.$transaction(write);
  } catch (error) {
    // Prisma has already rolled back the transaction when this handler runs.
    if (error instanceof Prisma.PrismaClientKnownRequestError &&
        (error.code === 'P2034' || (error.code === 'P2010' &&
          ['40P01', '55P03', '40001'].includes(String(error.meta?.code))))) {
      throw new ServiceUnavailableException({
        statusCode: HttpStatus.SERVICE_UNAVAILABLE,
        error: 'OTA_MAPPING_RETRY',
        message: 'The OTA mapping write conflicted with another transaction. Retry the request.',
      });
    }
    throw error;
  }
}
