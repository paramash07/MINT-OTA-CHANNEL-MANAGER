import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { HealthDependencyStatus } from '@mint/shared';

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleDestroy {
  private readonly logger = new Logger(PrismaService.name);

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }

  async checkHealth(): Promise<HealthDependencyStatus> {
    const start = Date.now();
    try {
      await this.$queryRaw`SELECT 1`;
      return {
        status: 'up',
        latencyMs: Date.now() - start,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Database connection failed';
      this.logger.warn(`Database health check failed: ${message}`);
      return {
        status: 'down',
        latencyMs: Date.now() - start,
        message: 'PostgreSQL unreachable',
      };
    }
  }
}

