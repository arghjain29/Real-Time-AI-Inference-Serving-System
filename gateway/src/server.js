import pino from 'pino';
import { createApp } from './app.js';
import { Batcher } from './batcher.js';
import { config } from './config.js';
import { ModelClient } from './model-client.js';

const logger = pino({
  base: { service: 'gateway' },
  timestamp: pino.stdTimeFunctions.isoTime,
  formatters: { level: (label) => ({ level: label }) },
});
const modelClient = new ModelClient(config.model);
const batcher = new Batcher({ modelClient, ...config.batching });

const server = createApp({ batcher, logger }).listen(config.port, (error) => {
  if (error) throw error;
  logger.info({ port: config.port, modelUrl: config.model.url }, 'gateway listening');
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
