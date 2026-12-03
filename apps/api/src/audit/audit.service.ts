import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

export interface AuditLogInput {
  tenantId?: string | null;
  actorUserId?: string | null;
  action: string;
  resourceType: string;
  resourceId?: string | null;
  metadata?: Record<string, unknown>;
  ipAddress?: string | null;
}

const SENSITIVE_KEY_PATTERN =
  /(password|token|secret|hash|key|credential|nonce|tag|authorization|cookie|guestname|guestemail|guestphone|email|phone)/i;

@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);

  constructor(private readonly prisma: PrismaService) {}

  async record(input: AuditLogInput): Promise<void> {
    try {
      const sanitizedMetadata = input.metadata
        ? (this.sanitize(input.metadata) as Prisma.InputJsonValue)
        : undefined;

      await this.prisma.auditLog.create({
        data: {
          tenantId: input.tenantId ?? null,
          actorUserId: input.actorUserId ?? null,
          action: input.action,
          resourceType: input.resourceType,
          resourceId: input.resourceId ?? null,
          metadataJson: sanitizedMetadata,
          ipAddress: input.ipAddress ?? null,
        },
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Audit write failed';
      this.logger.error(`Failed to record audit log (${input.action}): ${msg}`);
    }
  }

  async listForTenant(tenantId: string, limit = 50) {
    return this.prisma.auditLog.findMany({
      where: { tenantId },
      orderBy: { createdAt: 'desc' },
      take: Math.min(limit, 200),
    });
  }

  async listPlatform(limit = 100) {
    return this.prisma.auditLog.findMany({
      orderBy: { createdAt: 'desc' },
      take: Math.min(limit, 200),
    });
  }

  private sanitize(value: Record<string, unknown>): Record<string, unknown> {
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (SENSITIVE_KEY_PATTERN.test(k)) {
        clean[k] = '[REDACTED]';
      } else if (v && typeof v === 'object' && !Array.isArray(v)) {
        clean[k] = this.sanitize(v as Record<string, unknown>);
      } else {
        clean[k] = v;
      }
    }
    return clean;
  }
}

