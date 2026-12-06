import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { OtaWorkerModule } from './ota/sync/ota-worker.module';

async function bootstrap(): Promise<void> {
  const logger = new Logger('OtaWorkerBootstrap');
  const app = await NestFactory.createApplicationContext(OtaWorkerModule);
  app.enableShutdownHooks();

  const shutdown = async (signal: string): Promise<void> => {
    logger.log(`Received ${signal}, shutting down OTA worker...`);
    await app.close();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  logger.log('MINT OTA worker process is running');
}

void bootstrap();

