import pino from "pino";
import { createApp } from "./app.js";
import { Batcher } from "./batcher.js";
import { CircuitBreaker } from "./circuit-breaker.js";
import { config } from "./config.js";
import { Embedder } from "./embedder.js";
import { Metrics } from "./metrics.js";
import { ModelClient } from "./model-client.js";
import { SemanticCache } from "./semantic-cache.js";

const logger = pino({
  base: { service: "gateway" },
  timestamp: pino.stdTimeFunctions.isoTime,
  formatters: { level: (label) => ({ level: label }) },
});
const metrics = new Metrics(config.metrics);
const modelClient = new ModelClient({
  ...config.model,
  onCall: (call) => metrics.recordModelCall(call),
});
const breaker = new CircuitBreaker({
  modelClient,
  ...config.breaker,
  onStateChange: (change) =>
    logger.warn(change, "circuit breaker changed state"),
});
const batcher = new Batcher({ modelClient: breaker, ...config.batching });
const embedder = await Embedder.load(config.embeddingModel);
const cache = new SemanticCache({ embedder, ...config.cache });

const server = createApp({ batcher, breaker, cache, logger, metrics }).listen(
  config.port,
  (error) => {
    if (error) throw error;
    logger.info(
      { port: config.port, modelUrl: config.model.url },
      "gateway listening",
    );
  },
);

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
