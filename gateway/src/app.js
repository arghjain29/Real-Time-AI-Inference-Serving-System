import express from "express";
import { ModelError } from "./model-client.js";
import { requestLog } from "./request-log.js";

const MAX_PROMPT_LENGTH = 8000;

function findPromptProblem(prompt) {
  if (typeof prompt !== "string" || prompt.trim() === "")
    return "prompt must be a non-empty string";
  if (prompt.length > MAX_PROMPT_LENGTH)
    return `prompt must be at most ${MAX_PROMPT_LENGTH} characters`;
  return null;
}

/** Sends an error response and records the error in the request's log line. */
function sendError(res, status, code, message, logDetails = {}) {
  if (res.locals.log) res.locals.log.error = { code, message, ...logDetails };
  res
    .status(status)
    .json({ requestId: res.locals.requestId, error: { code, message } });
}

/** Results and errors from the batcher both say which batch they came from. */
function logModelCall(
  log,
  { batchId, batchSize, latencyMs, queueMs, inferenceMs },
) {
  Object.assign(log, {
    batchId,
    batchSize,
    modelLatencyMs: latencyMs,
    modelQueueLatencyMs: queueMs,
    modelInferenceLatencyMs: inferenceMs,
  });
}

/** The cache only saves work, so a problem with it must not fail the request. */
async function lookUpCache(cache, prompt, log) {
  const startedAt = performance.now();
  let cached;
  try {
    cached = await cache.lookup(prompt);
  } catch (error) {
    cached = { status: "bypass" };
    log.cacheError = error.message;
  }
  log.cache = cached.status;
  log.cacheSimilarity = cached.similarity;
  log.cacheLatencyMs = performance.now() - startedAt;
  return cached;
}

export function createApp({ batcher, breaker, cache, logger, metrics }) {
  const app = express();
  app.disable("x-powered-by");

  app.get("/health", (req, res) => {
    res.json({ status: "ok", service: "gateway" });
  });

  app.get("/metrics", (req, res) => {
    res.json({
      circuitBreaker: breaker.getStatus(),
      now: { ...batcher.getStatus(), cacheEntries: cache.entries.size },
      ...metrics.report(),
    });
  });

  // The log comes before JSON parsing so that malformed requests are logged too.
  app.post(
    "/infer",
    requestLog({ logger, metrics }),
    express.json(),
    async (req, res) => {
      const prompt = req.body?.prompt;
      const problem = findPromptProblem(prompt);
      if (problem) return sendError(res, 400, "INVALID_REQUEST", problem);

      const { requestId, log } = res.locals;
      const cached = await lookUpCache(cache, prompt, log);
      res.set("X-Cache", cached.status);
      if (cached.status === "hit")
        return res.json({ requestId, output: cached.output });

      log.circuit = breaker.getState();
      try {
        breaker.checkRequest();
        const result = await batcher.predict(requestId, prompt);
        logModelCall(log, result);
        if (cached.status === "miss")
          cache.store(prompt, cached.embedding, result.output);
        res.json({ requestId, output: result.output });
      } catch (error) {
        logModelCall(log, error);
        if (!(error instanceof ModelError) || !cached.stale) throw error;

        log.cache = "stale";
        log.cacheSimilarity = cached.stale.similarity;
        log.error = { code: error.code, message: error.message };
        res.set("X-Cache", "stale");
        res.json({ requestId, output: cached.stale.output });
      }
    },
  );

  app.use((req, res) => {
    sendError(res, 404, "NOT_FOUND", `No route for ${req.method} ${req.path}`);
  });

  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    if (error instanceof ModelError) {
      if (error.retryAfterSeconds)
        res.set("Retry-After", String(error.retryAfterSeconds));
      return sendError(res, error.status, error.code, error.message, {
        cause: error.cause?.cause?.code,
      });
    }
    if (error.status >= 400 && error.status < 500) {
      return sendError(res, error.status, "INVALID_REQUEST", error.message);
    }
    sendError(res, 500, "INTERNAL_ERROR", "Unexpected error", {
      stack: error.stack,
    });
  });

  return app;
}
