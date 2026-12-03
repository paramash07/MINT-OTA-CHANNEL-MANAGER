import { Test, TestingModule } from '@nestjs/testing';
import { HealthController } from './health.controller';
import { HealthService } from './health.service';

describe('HealthController', () => {
  let controller: HealthController;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [HealthController],
      providers: [
        {
          provide: HealthService,
          useValue: {
            getHealth: jest.fn().mockResolvedValue({
              status: 'degraded',
              service: 'mint-api',
              version: '0.1.0',
              timestamp: '2026-12-03T00:00:00.000Z',
              uptimeSeconds: 10,
              dependencies: {
                database: { status: 'down', message: 'PostgreSQL unreachable' },
                redis: { status: 'down', message: 'Redis unreachable' },
              },
            }),
          },
        },
      ],
    }).compile();

    controller = module.get<HealthController>(HealthController);
  });

  it('returns liveness status ok', () => {
    const result = controller.live();
    expect(result.status).toBe('ok');
    expect(result.timestamp).toBeDefined();
  });

  it('returns dependency health report', async () => {
    const result = await controller.check();
    expect(result.service).toBe('mint-api');
    expect(result.dependencies.database.status).toBe('down');
    expect(result.dependencies.redis.status).toBe('down');
  });
});

