import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { HealthDependencyStatus, HealthStatusResponse } from '@mint/shared';
import Redis from 'ioredis';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class HealthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
  ) {}

  async getHealth(): Promise<HealthStatusResponse> {
    const [database, redis] = await Promise.all([
      this.prisma.checkHealth(),
      this.checkRedis(),
    ]);

    const allUp = database.status === 'up' && redis.status === 'up';

    return {
      status: allUp ? 'ok' : 'degraded',
      service: 'mint-api',
      version: '0.1.0',
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.floor(process.uptime()),
      dependencies: {
        database,
        redis,
      },
    };
  }

  private async checkRedis(): Promise<HealthDependencyStatus> {
    const host = this.configService.get<string>('REDIS_HOST', 'localhost');
    const port = this.configService.get<number>('REDIS_PORT', 6379);
    const password = this.configService.get<string>('REDIS_PASSWORD') || undefined;

    const start = Date.now();
    const client = new Redis({
      host,
      port,
      password,
      lazyConnect: true,
      connectTimeout: 1000,
      maxRetriesPerRequest: 0,
      retryStrategy: () => null,
    });
    client.on('error', () => {
      // Handled gracefully in try/catch below
    });

    try {
      await client.connect();
      const pong = await client.ping();
      return {
        status: pong === 'PONG' ? 'up' : 'down',
        latencyMs: Date.now() - start,
      };
    } catch {
      return {
        status: 'down',
        latencyMs: Date.now() - start,
        message: 'Redis unreachable',
      };
    } finally {
      client.disconnect();
    }
  }
}

