import { AuditService } from './audit.service';

describe('AuditService PII & Secret Redaction', () => {
  it('redacts guest PII and auth secrets before persisting audit metadata', async () => {
    const createMock = jest.fn().mockResolvedValue({});
    const service = new AuditService({
      auditLog: { create: createMock },
    } as never);

    await service.record({
      tenantId: 't1',
      actorUserId: 'u1',
      action: 'RESERVATION_CREATED',
      resourceType: 'Reservation',
      resourceId: 'r1',
      metadata: {
        reservationCode: 'MINT-2026-0001',
        guestName: 'Aarav Mehta',
        guestEmail: 'aarav@example.com',
        guestPhone: '+919876543210',
        email: 'alt@example.com',
        phone: '1234567890',
        password: 'secret',
        nested: {
          apiKey: 'xyz',
          nights: 3,
        },
      },
    });

    expect(createMock).toHaveBeenCalledTimes(1);
    const saved = createMock.mock.calls[0][0].data.metadataJson;
    expect(saved.reservationCode).toBe('MINT-2026-0001');
    expect(saved.guestName).toBe('[REDACTED]');
    expect(saved.guestEmail).toBe('[REDACTED]');
    expect(saved.guestPhone).toBe('[REDACTED]');
    expect(saved.email).toBe('[REDACTED]');
    expect(saved.phone).toBe('[REDACTED]');
    expect(saved.password).toBe('[REDACTED]');
    expect(saved.nested.apiKey).toBe('[REDACTED]');
    expect(saved.nested.nights).toBe(3);
  });

  it('redacts OTA credential fields even if accidentally supplied', async () => {
    const createMock = jest.fn().mockResolvedValue({});
    const service = new AuditService({
      auditLog: { create: createMock },
    } as never);

    await service.record({
      tenantId: 'tenant-1',
      actorUserId: 'user-1',
      action: 'OTA_CREDENTIALS_UPDATED',
      resourceType: 'OtaChannelAccount',
      resourceId: 'account-1',
      metadata: {
        providerCode: 'BOOKING_COM',
        apiKey: 'never-persist',
        encryptedCredentials: 'never-persist',
        accessToken: 'never-persist',
        keyVersion: 2,
      },
    });

    const saved = createMock.mock.calls[0][0].data.metadataJson;
    expect(saved.providerCode).toBe('BOOKING_COM');
    expect(saved.apiKey).toBe('[REDACTED]');
    expect(saved.encryptedCredentials).toBe('[REDACTED]');
    expect(saved.accessToken).toBe('[REDACTED]');
    expect(saved.keyVersion).toBe('[REDACTED]');
  });
});

