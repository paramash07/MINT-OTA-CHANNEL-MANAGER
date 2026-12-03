import {
  ConflictException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { AuthResponse, AuthSessionUser, UserRole } from '@mint/shared';
import { randomUUID } from 'crypto';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { LoginDto, RegisterHotelDto } from './dto/auth.dto';
import { LoginRateLimiterService } from './login-rate-limiter.service';
import { PasswordService } from './password.service';

export interface IssuedAuthSession {
  response: AuthResponse;
  rawRefreshToken: string;
}

@Injectable()
export class AuthService {
  private readonly accessTtlSeconds = 15 * 60;
  private readonly refreshTtlDays = 7;

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly passwordService: PasswordService,
    private readonly rateLimiter: LoginRateLimiterService,
    private readonly auditService: AuditService,
  ) {}

  async registerHotel(
    dto: RegisterHotelDto,
    ipAddress?: string,
    userAgent?: string,
  ): Promise<IssuedAuthSession> {
    const email = dto.email.trim().toLowerCase();
    const existing = await this.prisma.user.findUnique({ where: { email }, select: { id: true } });
    if (existing) {
      throw new ConflictException('Unable to complete registration with the provided details');
    }

    const passwordHash = await this.passwordService.hashPassword(dto.password);
    const slug = `${dto.tenantName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 60)}-${randomUUID().slice(0, 8)}`;

    const created = await this.prisma.$transaction(async (tx) => {
      const tenant = await tx.tenant.create({
        data: {
          name: dto.tenantName.trim(),
          slug,
          status: 'TRIAL',
          tier: 'STARTER',
          contactEmail: email,
        },
      });

      const user = await tx.user.create({
        data: {
          tenantId: tenant.id,
          email,
          passwordHash,
          fullName: dto.fullName.trim(),
          role: 'TENANT_OWNER',
          isActive: true,
        },
      });

      const property = await tx.property.create({
        data: {
          tenantId: tenant.id,
          name: dto.propertyName.trim(),
          propertyType: dto.propertyType,
          timezone: dto.timezone.trim(),
          currency: dto.currency.trim().toUpperCase(),
          countryCode: dto.countryCode.trim().toUpperCase(),
          city: dto.city.trim(),
          address: dto.address?.trim() || null,
          contactEmail: email,
          contactPhone: dto.contactPhone?.trim() || null,
        },
      });

      await tx.userPropertyAccess.create({
        data: {
          tenantId: tenant.id,
          userId: user.id,
          propertyId: property.id,
        },
      });

      const starterPlan = await tx.subscriptionPlan.upsert({
        where: { code: 'STARTER' },
        update: {},
        create: {
          code: 'STARTER',
          name: 'Starter',
          maxProperties: 2,
          maxRoomTypes: 20,
          monthlyPriceCents: 299900,
          yearlyPriceCents: 2999000,
          currency: 'INR',
        },
      });

      const now = new Date();
      const trialEnd = new Date(now.getTime() + 14 * 24 * 60 * 60 * 1000);
      await tx.tenantSubscription.create({
        data: {
          tenantId: tenant.id,
          planId: starterPlan.id,
          status: 'TRIAL',
          billingInterval: 'MONTHLY',
          trialEndsAt: trialEnd,
          currentPeriodStart: now,
          currentPeriodEnd: trialEnd,
        },
      });

      return { tenant, user, property };
    });

    await this.auditService.record({
      tenantId: created.tenant.id,
      actorUserId: created.user.id,
      action: 'HOTEL_REGISTERED',
      resourceType: 'Tenant',
      resourceId: created.tenant.id,
      metadata: { propertyId: created.property.id },
      ipAddress,
    });

    return this.issueSession(
      {
        id: created.user.id,
        tenantId: created.tenant.id,
        email: created.user.email,
        fullName: created.user.fullName,
        role: UserRole.TENANT_OWNER,
        propertyIds: [created.property.id],
      },
      undefined,
      ipAddress,
      userAgent,
    );
  }

  async login(
    dto: LoginDto,
    ipAddress?: string,
    userAgent?: string,
  ): Promise<IssuedAuthSession> {
    const email = dto.email.trim().toLowerCase();
    const rateKey = `${ipAddress ?? 'unknown'}:${email}`;
    await this.rateLimiter.assertNotRateLimited(rateKey);

    const user = await this.prisma.user.findUnique({
      where: { email },
      select: {
        id: true,
        tenantId: true,
        email: true,
        fullName: true,
        passwordHash: true,
        role: true,
        isActive: true,
        tenant: { select: { status: true } },
        propertyAccess: { select: { propertyId: true } },
      },
    });

    const passwordValid = user
      ? await this.passwordService.verifyPassword(dto.password, user.passwordHash)
      : false;

    if (!user || !passwordValid || !user.isActive || user.tenant?.status === 'SUSPENDED') {
      await this.rateLimiter.recordFailure(rateKey);
      await this.auditService.record({
        tenantId: user?.tenantId ?? null,
        actorUserId: user?.id ?? null,
        action: 'AUTH_LOGIN_FAILED',
        resourceType: 'User',
        resourceId: user?.id ?? null,
        metadata: { reason: 'invalid_credentials_or_inactive' },
        ipAddress,
      });
      throw new UnauthorizedException('Invalid email or password');
    }

    await this.rateLimiter.clear(rateKey);
    await this.prisma.user.update({
      where: { id: user.id },
      data: { lastLoginAt: new Date() },
    });

    await this.auditService.record({
      tenantId: user.tenantId,
      actorUserId: user.id,
      action: 'AUTH_LOGIN_SUCCESS',
      resourceType: 'User',
      resourceId: user.id,
      ipAddress,
    });

    return this.issueSession(
      {
        id: user.id,
        tenantId: user.tenantId,
        email: user.email,
        fullName: user.fullName,
        role: user.role as UserRole,
        propertyIds: user.propertyAccess.map((p) => p.propertyId),
      },
      undefined,
      ipAddress,
      userAgent,
    );
  }

  async refresh(
    rawRefreshToken: string | undefined,
    ipAddress?: string,
    userAgent?: string,
  ): Promise<IssuedAuthSession> {
    if (!rawRefreshToken) {
      throw new UnauthorizedException('Refresh token is required');
    }

    const tokenHash = this.passwordService.hashToken(rawRefreshToken);
    const existing = await this.prisma.refreshToken.findUnique({
      where: { tokenHash },
      include: {
        user: {
          select: {
            id: true,
            tenantId: true,
            email: true,
            fullName: true,
            role: true,
            isActive: true,
            tenant: { select: { status: true } },
            propertyAccess: { select: { propertyId: true } },
          },
        },
      },
    });

    if (!existing) {
      throw new UnauthorizedException('Invalid refresh token');
    }

    // Reuse detection: if an already-revoked refresh token is presented, revoke entire family
    if (existing.revokedAt !== null) {
      await this.prisma.refreshToken.updateMany({
        where: { tokenFamily: existing.tokenFamily, revokedAt: null },
        data: { revokedAt: new Date() },
      });

      await this.auditService.record({
        tenantId: existing.tenantId,
        actorUserId: existing.userId,
        action: 'AUTH_REFRESH_REUSE_DETECTED',
        resourceType: 'RefreshToken',
        resourceId: existing.id,
        metadata: { tokenFamily: existing.tokenFamily },
        ipAddress,
      });

      throw new UnauthorizedException('Refresh token has been revoked');
    }

    if (existing.expiresAt <= new Date()) {
      await this.prisma.refreshToken.update({
        where: { id: existing.id },
        data: { revokedAt: new Date() },
      });
      throw new UnauthorizedException('Refresh token expired');
    }

    const user = existing.user;
    if (!user.isActive || user.tenant?.status === 'SUSPENDED') {
      throw new UnauthorizedException('Account is inactive or suspended');
    }

    const newRawToken = this.passwordService.generateRandomToken();
    const newHash = this.passwordService.hashToken(newRawToken);
    const expiresAt = new Date(Date.now() + this.refreshTtlDays * 24 * 60 * 60 * 1000);

    await this.prisma.$transaction(async (tx) => {
      const next = await tx.refreshToken.create({
        data: {
          userId: user.id,
          tenantId: user.tenantId,
          tokenFamily: existing.tokenFamily,
          tokenHash: newHash,
          expiresAt,
          ipAddress: ipAddress ?? null,
          userAgent: userAgent?.slice(0, 255) ?? null,
        },
      });

      await tx.refreshToken.update({
        where: { id: existing.id },
        data: {
          revokedAt: new Date(),
          replacedByTokenId: next.id,
        },
      });
    });

    await this.auditService.record({
      tenantId: user.tenantId,
      actorUserId: user.id,
      action: 'AUTH_TOKEN_REFRESHED',
      resourceType: 'RefreshToken',
      resourceId: existing.id,
      ipAddress,
    });

    const sessionUser: AuthSessionUser = {
      id: user.id,
      tenantId: user.tenantId,
      email: user.email,
      fullName: user.fullName,
      role: user.role as UserRole,
      propertyIds: user.propertyAccess.map((p) => p.propertyId),
    };

    const accessToken = await this.signAccessToken(sessionUser);

    return {
      response: {
        accessToken,
        expiresInSeconds: this.accessTtlSeconds,
        user: sessionUser,
      },
      rawRefreshToken: newRawToken,
    };
  }

  async logout(rawRefreshToken: string | undefined, ipAddress?: string): Promise<void> {
    if (!rawRefreshToken) {
      return;
    }

    const tokenHash = this.passwordService.hashToken(rawRefreshToken);
    const existing = await this.prisma.refreshToken.findUnique({
      where: { tokenHash },
      select: { id: true, userId: true, tenantId: true, revokedAt: true },
    });

    if (existing && !existing.revokedAt) {
      await this.prisma.refreshToken.update({
        where: { id: existing.id },
        data: { revokedAt: new Date() },
      });

      await this.auditService.record({
        tenantId: existing.tenantId,
        actorUserId: existing.userId,
        action: 'AUTH_LOGOUT',
        resourceType: 'RefreshToken',
        resourceId: existing.id,
        ipAddress,
      });
    }
  }

  private async issueSession(
    sessionUser: AuthSessionUser,
    tokenFamily = randomUUID(),
    ipAddress?: string,
    userAgent?: string,
  ): Promise<IssuedAuthSession> {
    const rawRefreshToken = this.passwordService.generateRandomToken();
    const tokenHash = this.passwordService.hashToken(rawRefreshToken);
    const expiresAt = new Date(Date.now() + this.refreshTtlDays * 24 * 60 * 60 * 1000);

    await this.prisma.refreshToken.create({
      data: {
        userId: sessionUser.id,
        tenantId: sessionUser.tenantId,
        tokenFamily,
        tokenHash,
        expiresAt,
        ipAddress: ipAddress ?? null,
        userAgent: userAgent?.slice(0, 255) ?? null,
      },
    });

    const accessToken = await this.signAccessToken(sessionUser);

    return {
      response: {
        accessToken,
        expiresInSeconds: this.accessTtlSeconds,
        user: sessionUser,
      },
      rawRefreshToken,
    };
  }

  private async signAccessToken(user: AuthSessionUser): Promise<string> {
    return this.jwtService.signAsync(
      {
        sub: user.id,
        tenantId: user.tenantId,
        role: user.role,
        type: 'access',
      },
      {
        secret: this.configService.get<string>('JWT_ACCESS_SECRET'),
        expiresIn: this.accessTtlSeconds,
      },
    );
  }
}

