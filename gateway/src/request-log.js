import { randomUUID } from "node:crypto";

/** Rounds every latency field to 0.1ms to keep log lines readable. */
function roundLatencies(entry) {
  for (const [name, value] of Object.entries(entry)) {
    if (name.endsWith("LatencyMs") && value !== undefined)
      entry[name] = Math.round(value * 10) / 10;
  }
  return entry;
}

function levelFor(status) {
  if (status >= 500) return "error";
  if (status >= 400) return "warn";
  return "info";
}

/**
 * Gives each request an ID. When it ends, writes one log line and counts it in the metrics.
 * Handlers add details to that line by setting fields on `res.locals.log`.
 */
export function requestLog({ logger, metrics }) {
  return (req, res, next) => {
    const startedAt = performance.now();
    const requestId = randomUUID();
    res.locals.requestId = requestId;
    res.locals.log = {};
    res.set("X-Request-Id", requestId);

    // 'close' also fires when the client disconnects before getting an answer.
    res.on("close", () => {
      const totalLatencyMs = performance.now() - startedAt;
      const entry = roundLatencies({
        requestId,
        ...res.locals.log,
        totalLatencyMs,
      });

      if (!res.writableFinished) {
        entry.error ??= {
          code: "CLIENT_DISCONNECTED",
          message: "Client left before the response was sent",
        };
        metrics.recordRequest(entry);
        logger.warn(entry, "request aborted");
        return;
      }
      entry.status = res.statusCode;
      metrics.recordRequest(entry);
      logger[levelFor(res.statusCode)](entry, "request completed");
    });

    next();
  };
}
