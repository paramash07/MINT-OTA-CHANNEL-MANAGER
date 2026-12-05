import { ConfigService } from '@nestjs/config';
import { randomBytes } from 'crypto';
import { inspect } from 'util';
import { CredentialEncryptionService } from './credential-encryption.service';
import { OtaCredentialAccessService } from './ota-credential-access.service';

const SECRET = 'access-service-secret';
const scope = { tenantId: 'tenant-1', propertyId: 'property-1', accountId: 'account-1' };

function setup(overrides: Record<string, unknown> | null = {}) {
  const encryption = new CredentialEncryptionService(
    new ConfigService({ ENCRYPTION_MASTER_KEY: randomBytes(32).toString('base64'), ENCRYPTION_KEY_VERSION: 1 }),
  );
  const envelope = encryption.encryptJson({ apiKey: SECRET }, 'tenant-1', 'account-1');
  const row =
    overrides === null
      ? null
      : {
          id: 'account-1',
          tenantId: 'tenant-1',
          status: 'CONNECTED',
          encryptedCredentials: envelope.ciphertext,
          credentialNonce: envelope.nonce,
          credentialAuthTag: envelope.authTag,
          credentialKeyVersion: envelope.keyVersion,
          credentialsRevokedAt: null,
          tenant: { status: 'ACTIVE' },
          property: { isActive: true },
          ...overrides,
        };
  const findFirst = jest.fn().mockResolvedValue(row);
  const prisma = { otaChannelAccount: { findFirst } } as never;
  return { service: new OtaCredentialAccessService(prisma, encryption), findFirst, encryption };
}

async function expectCode(p: Promise<unknown>, code: string) {
  await expect(p).rejects.toMatchObject({ code, category: 'NOT_CONFIGURED', retryable: false });
}

describe('OtaCredentialAccessService', () => {
  it('scopes the lookup by tenant, property and account together', async () => {
    const { service, findFirst } = setup();
    await service.openCredentials(scope);
    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'account-1', tenantId: 'tenant-1', propertyId: 'property-1' } }),
    );
  });

  it('returns a redacting handle for an enabled account with stored credentials', async () => {
    const { service } = setup();
    const handle = await service.openCredentials(scope);
    expect(handle.getString('apiKey')).toBe(SECRET);
    expect(JSON.stringify(handle)).not.toContain(SECRET);
    expect(inspect(handle)).not.toContain(SECRET);
  });

  it('refuses a missing or out-of-scope account', async () => {
    await expectCode(setup(null).service.openCredentials(scope), 'OTA_ACCOUNT_NOT_FOUND');
  });

  it.each(['DISABLED', 'DISCONNECTED', 'ERROR', 'CONNECTING'])('refuses an account in status %s', async (status) => {
    await expectCode(setup({ status }).service.openCredentials(scope), 'OTA_ACCOUNT_NOT_ENABLED');
  });

  it.each(['ACTIVE', 'TRIAL'])('allows a %s tenant', async (status) => {
    const handle = await setup({ tenant: { status } }).service.openCredentials(scope);
    expect(handle.has('apiKey')).toBe(true);
  });

  it('refuses a suspended tenant before decrypting anything', async () => {
    const { service, encryption } = setup({ tenant: { status: 'SUSPENDED' } });
    const decrypt = jest.spyOn(encryption, 'decryptJson');
    await expect(service.openCredentials(scope)).rejects.toMatchObject({
      code: 'OTA_TENANT_SUSPENDED',
      category: 'PERMISSION',
      retryable: false,
    });
    expect(decrypt).not.toHaveBeenCalled();
  });

  it('refuses an inactive property', async () => {
    await expectCode(setup({ property: { isActive: false } }).service.openCredentials(scope), 'OTA_PROPERTY_INACTIVE');
  });

  it('refuses revoked or incomplete credentials', async () => {
    await expectCode(setup({ credentialsRevokedAt: new Date() }).service.openCredentials(scope), 'OTA_CREDENTIALS_NOT_CONFIGURED');
    await expectCode(setup({ encryptedCredentials: null }).service.openCredentials(scope), 'OTA_CREDENTIALS_NOT_CONFIGURED');
    await expectCode(setup({ credentialKeyVersion: null }).service.openCredentials(scope), 'OTA_CREDENTIALS_NOT_CONFIGURED');
  });

  it('cannot decrypt credentials stored for a different tenant or account (AAD binding)', async () => {
    // Ciphertext from account-1 copied onto another account id fails authentication.
    const { service } = setup({ id: 'account-2' });
    const p = service.openCredentials({ ...scope, accountId: 'account-2' });
    await expectCode(p, 'OTA_CREDENTIALS_UNREADABLE');
    await expect(p).rejects.not.toThrow(/tamper/);
    const other = setup({ tenantId: 'tenant-2' });
    await expectCode(other.service.openCredentials({ ...scope, tenantId: 'tenant-2' }), 'OTA_CREDENTIALS_UNREADABLE');
  });
});
