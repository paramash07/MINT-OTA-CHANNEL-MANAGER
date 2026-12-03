import { PasswordService } from './password.service';

describe('PasswordService', () => {
  const service = new PasswordService();

  it('hashes and verifies passwords with Argon2id', async () => {
    const hash = await service.hashPassword('StrongHotelPass#2026');
    expect(hash.startsWith('$argon2id$')).toBe(true);
    expect(await service.verifyPassword('StrongHotelPass#2026', hash)).toBe(true);
    expect(await service.verifyPassword('WrongPassword', hash)).toBe(false);
  });

  it('produces deterministic SHA-256 token hashes without storing raw token', () => {
    const raw = service.generateRandomToken();
    const h1 = service.hashToken(raw);
    const h2 = service.hashToken(raw);
    expect(h1).toBe(h2);
    expect(h1).not.toBe(raw);
    expect(h1).toHaveLength(64);
  });
});

