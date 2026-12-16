import { InboundWorkerStartupError, readInboundWorkerConfig } from './inbound-worker.config';

async function bootstrap(): Promise<void> {
  const config = readInboundWorkerConfig(process.env);
  if (!config) {
    process.stdout.write('Synthetic inbound worker disabled\n');
    return;
  }

  // Keep dependency debug logs from printing the validated datasource or SQL parameters.
  delete process.env.DEBUG;
  delete process.env.RUST_LOG;
  delete process.env.PRISMA_LOG_QUERIES;

  const { createInboundPrismaClient } = await import('./inbound-prisma-client');
  const prisma = createInboundPrismaClient(config.databaseUrl);
  try {
    const { verifyInboundWorkerFixture } = await import('./inbound-startup-probe');
    await verifyInboundWorkerFixture(prisma, config);
    const { verifySyntheticInboundStartup } = await import('./synthetic-inbound-worker.module');
    await verifySyntheticInboundStartup(config, prisma);
  } finally {
    await prisma.$disconnect();
  }
  process.stdout.write('Synthetic inbound worker startup verified\n');
}

void bootstrap().catch((error: unknown) => {
  const check = error instanceof InboundWorkerStartupError ? error.check : 'STARTUP';
  process.stderr.write(`Synthetic inbound worker refused startup (${check})\n`);
  process.exitCode = 1;
});
