import { getEnv } from '../foundation/config/env.js';
import { prisma } from '../foundation/database/prisma.js';
import { logger } from '../foundation/observability/logger.js';
import { buildApp } from './app.js';

async function start() {
  const env = getEnv();
  const app = await buildApp();

  const shutdown = async () => {
    logger.info('Shutting down fieldo-api...');
    await app.close();
    await prisma.$disconnect();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  await app.listen({ port: env.PORT, host: env.HOST });
  logger.info({ port: env.PORT, host: env.HOST }, 'fieldo-api listening');
}

start().catch((err) => {
  logger.error({ err }, 'Failed to start fieldo-api');
  process.exit(1);
});
