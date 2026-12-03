import { HttpException, HttpStatus, Injectable, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';

@Injectable()
export class LoginRateLimiterService implements OnModuleDestroy {
  private readonly maxAttempts = 5;
  private readonly windowSeconds = 60;
  private readonly memoryFallback = new Map<string, { count: number; expiresAt: number }>();
  private redisClient: Redis | null = null;

  constructor(private readonly configService: ConfigService) {
    const host = this.configService.get<string>('REDIS_HOST', 'localhost');
    const port = this.configService.get<number>('REDIS_PORT', 6379);
    const password = this.configService.get<string>('REDIS_PASSWORD') || undefined;

    this.redisClient = new Redis({
      host,
      port,
      password,
      lazyConnect: true,
      connectTimeout: 500,
      maxRetriesPerRequest: 0,
      retryStrategy: () => null,
    });
    this.redisClient.on('error', () => {
      // Fallback handled per call
    });
  }

  async onModuleDestroy(): Promise<void> {
    if (this.redisClient) {
      this.redisClient.disconnect();
    }
  }

  async assertNotRateLimited(key: string): Promise<void> {
    const count = await this.getCount(key);
    if (count >= this.maxAttempts) {
      throw new HttpException(
        'Too many login attempts. Please try again later.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  async recordFailure(key: string): Promise<void> {
    const redisKey = `rl:login:${key}`;
    if (this.redisClient) {
      try {
        if (this.redisClient.status === 'wait') {
          await this.redisClient.connect();
        }
        const count = await this.redisClient.incr(redisKey);
        if (count === 1) {
          await this.redisClient.expire(redisKey, this.windowSeconds);
        }
        return;
      } catch {
        // Fallback to memory
      }
    }

    const now = Date.now();
    const existing = this.memoryFallback.get(redisKey);
    if (!existing || existing.expiresAt <= now) {
      this.memoryFallback.set(redisKey, {
        count: 1,
        expiresAt: now + this.windowSeconds * 1000,
      });
    } else {
      existing.count += 1;
    }
  }

  async clear(key: string): Promise<void> {
    const redisKey = `rl:login:${key}`;
    this.memoryFallback.delete(redisKey);
    if (this.redisClient && this.redisClient.status === 'ready') {
      try {
        await this.redisClient.del(redisKey);
      } catch {
        // Ignore cleanup failure
      }
    }
  }

  private async getCount(key: string): Promise<number> {
    const redisKey = `rl:login:${key}`;
    if (this.redisClient) {
      try {
        if (this.redisClient.status === 'wait') {
          await this.redisClient.connect();
        }
        const val = await this.redisClient.get(redisKey);
        return val ? Number(val) : 0;
      } catch {
        // Fallback to memory
      }
    }

    const existing = this.memoryFallback.get(redisKey);
    if (!existing || existing.expiresAt <= Date.now()) {
      return 0;
    }
    return existing.count;
  }
}

