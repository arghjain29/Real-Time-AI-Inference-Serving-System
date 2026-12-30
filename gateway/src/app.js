import express from 'express';
import { ModelError } from './model-client.js';
import { requestLog } from './request-log.js';

const MAX_PROMPT_LENGTH = 8000;

function findPromptProblem(prompt) {
  if (typeof prompt !== 'string' || prompt.trim() === '') return 'prompt must be a non-empty string';
  if (prompt.length > MAX_PROMPT_LENGTH) return `prompt must be at most ${MAX_PROMPT_LENGTH} characters`;
  return null;
}

/** Sends an error response and records the error in the request's log line. */
function sendError(res, status, code, message, logDetails = {}) {
  if (res.locals.log) res.locals.log.error = { code, message, ...logDetails };
  res.status(status).json({ requestId: res.locals.requestId, error: { code, message } });
}

/** Results and errors from the batcher both say which batch they came from. */
function logModelCall(log, { batchId, batchSize, latencyMs }) {
  Object.assign(log, { batchId, batchSize, modelLatencyMs: latencyMs });
}

export function createApp({ batcher, logger }) {
  const app = express();
  app.disable('x-powered-by');

  app.get('/health', (req, res) => {
    res.json({ status: 'ok', service: 'gateway' });
  });

  // The log comes before JSON parsing so that malformed requests are logged too.
  app.post('/infer', requestLog(logger), express.json(), async (req, res) => {
    const prompt = req.body?.prompt;
    const problem = findPromptProblem(prompt);
    if (problem) return sendError(res, 400, 'INVALID_REQUEST', problem);

    const { requestId, log } = res.locals;
    try {
      const result = await batcher.predict(requestId, prompt);
      logModelCall(log, result);
      res.json({ requestId, output: result.output });
    } catch (error) {
      logModelCall(log, error);
      throw error;
    }
  });

  app.use((req, res) => {
    sendError(res, 404, 'NOT_FOUND', `No route for ${req.method} ${req.path}`);
  });

  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    if (error instanceof ModelError) {
      return sendError(res, error.status, error.code, error.message, { cause: error.cause?.cause?.code });
    }
    if (error.status >= 400 && error.status < 500) {
      return sendError(res, error.status, 'INVALID_REQUEST', error.message);
    }
    sendError(res, 500, 'INTERNAL_ERROR', 'Unexpected error', { stack: error.stack });
  });

  return app;
}
