import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuditService } from '../audit/audit.service';
import { PasswordService } from '../auth/password.service';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class MasterAdminBootstrapService implements OnModuleInit {
  private readonly logger = new Logger(MasterAdminBootstrapService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
    private readonly passwordService: PasswordService,
    private readonly auditService: AuditService,
  ) {}

  async onModuleInit(): Promise<void> {
    const email = this.configService.get<string>('MASTER_ADMIN_EMAIL')?.trim().toLowerCase();
    const password = this.configService.get<string>('MASTER_ADMIN_INITIAL_PASSWORD');

    if (!email || !password || password.length < 14 || password.includes('replace')) {
      return;
    }

    try {
      const existingMaster = await this.prisma.user.findFirst({
        where: { role: 'MINT_MASTER_ADMIN' },
        select: { id: true },
      });
      if (existingMaster) {
        return;
      }

      const passwordHash = await this.passwordService.hashPassword(password);
      const admin = await this.prisma.user.create({
        data: {
          tenantId: null,
          email,
          fullName: 'MINT Master Admin',
          passwordHash,
          role: 'MINT_MASTER_ADMIN',
          isActive: true,
        },
        select: { id: true },
      });

      await this.auditService.record({
        tenantId: null,
        actorUserId: admin.id,
        action: 'MASTER_ADMIN_PROVISIONED',
        resourceType: 'User',
        resourceId: admin.id,
      });

      this.logger.log('Initial MINT_MASTER_ADMIN provisioned from environment configuration');
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Bootstrap skipped';
      this.logger.warn(`Master Admin bootstrap skipped: ${msg}`);
    }
  }
}

