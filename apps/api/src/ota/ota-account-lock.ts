import { Prisma } from '@prisma/client';
import { OtaAccountScope } from './ota-credential-access.service';

/** Acquire before taking any OTA mapping or catalog target locks. */
export async function lockScopedOtaAccount(
  tx: Prisma.TransactionClient, { tenantId, propertyId, accountId }: OtaAccountScope,
): Promise<boolean> {
  const [account] = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "ota_channel_accounts"
    WHERE "tenantId" = ${tenantId}::uuid AND "propertyId" = ${propertyId}::uuid AND id = ${accountId}::uuid
    FOR UPDATE
  `;
  return account !== undefined;
}
