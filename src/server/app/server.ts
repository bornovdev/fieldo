import { getEnv } from '../foundation/config/env.js';
import { prisma } from '../foundation/database/prisma.js';
import { logger } from '../foundation/observability/logger.js';
import { buildApp } from './app.js';

async function start() {
  const env = getEnv();
  const app = await buildApp();

  const shutdown = async () => {
    logger.info('Shutting down fieldo-api...');
    let exitCode = 0;
    try {
      await app.close();
    } catch (err) {
      exitCode = 1;
      logger.error({ err }, 'Error closing Fastify app');
    } finally {
      try {
        await prisma.$disconnect();
      } catch (err) {
        exitCode = 1;
        logger.error({ err }, 'Error disconnecting Prisma');
      }
      process.exit(exitCode);
    }
  };

  process.on('SIGINT', () => {
    void shutdown();
  });
  process.on('SIGTERM', () => {
    void shutdown();
  });

  await app.listen({ port: env.PORT, host: env.HOST });
  logger.info({ port: env.PORT, host: env.HOST }, 'fieldo-api listening');
}

start().catch((err) => {
  logger.error({ err }, 'Failed to start fieldo-api');
  process.exit(1);
});
