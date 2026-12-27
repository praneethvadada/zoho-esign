import { createApp } from './app.js';
import { assertConfig, config } from './config/index.js';
import { closePool, getPool } from './db/pool.js';
import { startHrJobs, stopHrJobs } from './modules/hr/jobs.js';
import { startScheduler, stopScheduler } from './modules/zoho-sign/zohoSign.sync.js';
import { logger } from './utils/logger.js';

async function main() {
  assertConfig();
  await getPool().query('SELECT 1'); // fail fast if the database is unreachable

  const app = createApp();
  const server = app.listen(config.port, config.host, () => {
    logger.info(
      { host: config.host, port: config.port, env: config.nodeEnv, zohoEnvironment: config.zohoSign.environment, dataCenter: config.zohoSign.dataCenter },
      `${config.appName} listening on ${config.appBaseUrl}`,
    );
    if (config.zohoSign.environment === 'sandbox') {
      logger.warn('Zoho Sign SANDBOX mode: documents are test documents and are not legally binding.');
    }
  });
  startScheduler();
  startHrJobs();

  const shutdown = (signal) => {
    logger.info({ signal }, 'Shutting down');
    stopScheduler();
    stopHrJobs();
    server.close(async () => {
      await closePool();
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  logger.fatal({ err: err.message }, 'Failed to start');
  console.error(err.message);
  process.exit(1);
});
