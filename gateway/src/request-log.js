import { randomUUID } from 'node:crypto';

const roundMs = (ms) => Math.round(ms * 10) / 10;

function levelFor(status) {
  if (status >= 500) return 'error';
  if (status >= 400) return 'warn';
  return 'info';
}

/**
 * Gives each request an ID and writes one log line when it ends.
 * Handlers add details to that line by setting fields on `res.locals.log`.
 */
export function requestLog(logger) {
  return (req, res, next) => {
    const startedAt = performance.now();
    const requestId = randomUUID();
    res.locals.requestId = requestId;
    res.locals.log = {};
    res.set('X-Request-Id', requestId);

    // 'close' also fires when the client disconnects before getting an answer.
    res.on('close', () => {
      const { modelLatencyMs, ...details } = res.locals.log;
      const entry = { requestId, ...details };
      if (modelLatencyMs !== undefined) entry.modelLatencyMs = roundMs(modelLatencyMs);
      entry.totalLatencyMs = roundMs(performance.now() - startedAt);

      if (!res.writableFinished) {
        entry.error ??= { code: 'CLIENT_DISCONNECTED', message: 'Client left before the response was sent' };
        logger.warn(entry, 'request aborted');
        return;
      }
      entry.status = res.statusCode;
      logger[levelFor(res.statusCode)](entry, 'request completed');
    });

    next();
  };
}
