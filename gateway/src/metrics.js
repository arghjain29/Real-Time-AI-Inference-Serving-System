const round = (value, digits = 1) => Number(value.toFixed(digits));
const ratio = (part, whole, digits = 3) =>
  whole === 0 ? null : round(part / whole, digits);
const increment = (counts, key) => (counts[key] = (counts[key] ?? 0) + 1);

/** p50, p95 and p99 (nearest rank) of the values, ignoring missing ones. */
export function percentiles(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  const at = (percent) => {
    const value = sorted[Math.ceil((percent / 100) * sorted.length) - 1];
    return value === undefined ? null : round(value);
  };
  return { count: sorted.length, p50: at(50), p95: at(95), p99: at(99) };
}

/** Client errors and disconnects are kept apart from failures on our side. */
function outcomeOf({ status }) {
  if (status === undefined) return "aborted";
  if (status >= 500) return "failed";
  return status >= 400 ? "invalid" : "succeeded";
}

const createCounts = () => ({
  requests: {
    total: 0,
    succeeded: 0,
    failed: 0,
    invalid: 0,
    aborted: 0,
    errors: {},
  },
  cache: { hit: 0, miss: 0, stale: 0, bypass: 0, similaritySum: 0 },
  model: { calls: 0, inputs: 0, errors: {}, batchSizes: {} },
});

function countRequest({ requests, cache }, event) {
  requests.total += 1;
  requests[outcomeOf(event)] += 1;
  if (event.error) increment(requests.errors, event.error.code);
  if (event.cache) cache[event.cache] += 1;
  if (event.cache === "hit") cache.similaritySum += event.cacheSimilarity;
}

function countModelCall({ model }, { batchSize, error }) {
  model.calls += 1;
  model.inputs += batchSize;
  increment(model.batchSizes, batchSize);
  if (error) increment(model.errors, error);
}

function summarize({ requests, cache, model }) {
  const averageBatchSize = ratio(model.inputs, model.calls, 2);
  return {
    requests,
    cache: {
      hitRate: ratio(cache.hit, cache.hit + cache.miss + cache.stale),
      hits: cache.hit,
      misses: cache.miss,
      staleServed: cache.stale,
      bypassed: cache.bypass,
      averageHitSimilarity: ratio(cache.similaritySum, cache.hit),
      estimatedInferencesSaved: cache.hit,
      // Prompts share model calls, so a hit saves only a part of a call.
      estimatedModelCallsSaved: Math.round(cache.hit / (averageBatchSize ?? 1)),
    },
    batches: { averageSize: averageBatchSize, sizes: model.batchSizes },
    model: { calls: model.calls, errors: model.errors },
  };
}

/** Events of the last `windowMs`. Old ones are dropped in bulk to keep adding cheap. */
class RecentEvents {
  constructor(windowMs) {
    this.windowMs = windowMs;
    this.events = [];
  }

  add(event) {
    const now = Date.now();
    if (this.events.length > 0 && this.events[0].at <= now - 2 * this.windowMs)
      this.events = this.current();
    this.events.push({ ...event, at: now });
  }

  current() {
    const oldest = Date.now() - this.windowMs;
    return this.events.filter(({ at }) => at > oldest);
  }
}

/**
 * Collects numbers about requests and model calls.
 * - `recent` covers the last window, so it shows what is happening now
 * - `sinceStart` holds totals that only go up
 */
export class Metrics {
  constructor({ windowMs }) {
    this.windowMs = windowMs;
    this.startedAt = Date.now();
    this.totals = createCounts();
    this.recentRequests = new RecentEvents(windowMs);
    this.recentCalls = new RecentEvents(windowMs);
  }

  /** Takes the fields of the request's log line, so metrics and logs always agree. */
  recordRequest({ status, error, cache, cacheSimilarity, totalLatencyMs }) {
    const event = { status, error, cache, cacheSimilarity, totalLatencyMs };
    countRequest(this.totals, event);
    this.recentRequests.add(event);
  }

  /** Takes one call to the model: { batchSize, latencyMs, queueMs, inferenceMs, error }. */
  recordModelCall(call) {
    countModelCall(this.totals, call);
    this.recentCalls.add(call);
  }

  report() {
    const uptimeMs = Date.now() - this.startedAt;
    return {
      uptimeSeconds: Math.round(uptimeMs / 1000),
      recent: this.reportRecent(uptimeMs),
      sinceStart: summarize(this.totals),
    };
  }

  reportRecent(uptimeMs) {
    const requests = this.recentRequests.current();
    const calls = this.recentCalls.current();
    const counts = createCounts();
    for (const request of requests) countRequest(counts, request);
    for (const call of calls) countModelCall(counts, call);

    const seconds = Math.max(1000, Math.min(uptimeMs, this.windowMs)) / 1000;
    const { model, ...summary } = summarize(counts);
    return {
      windowSeconds: this.windowMs / 1000,
      requestsPerSecond: round(requests.length / seconds, 2),
      latencyMs: this.reportLatency(requests),
      ...summary,
      model: { ...model, latencyMs: this.reportModelLatency(calls) },
    };
  }

  /** Failures are separate: instant rejections would make the percentiles look good in an outage. */
  reportLatency(requests) {
    const latencyOf = (group) =>
      percentiles(group.map((request) => request.totalLatencyMs));
    const succeeded = requests.filter(
      (request) => outcomeOf(request) === "succeeded",
    );
    return {
      succeeded: latencyOf(succeeded),
      answeredByCache: latencyOf(
        succeeded.filter(({ cache }) => cache === "hit"),
      ),
      answeredByModel: latencyOf(
        succeeded.filter(({ cache }) => cache === "miss" || cache === "bypass"),
      ),
      failed: latencyOf(
        requests.filter((request) => outcomeOf(request) === "failed"),
      ),
    };
  }

  /**
   * Successful calls only. The round trip is measured at the gateway. If it is much longer than
   * queue + inference, the time went to the network or to a gateway too busy to read the answer.
   */
  reportModelLatency(calls) {
    const succeeded = calls.filter((call) => !call.error);
    return {
      roundTrip: percentiles(succeeded.map((call) => call.latencyMs)),
      queue: percentiles(succeeded.map((call) => call.queueMs)),
      inference: percentiles(succeeded.map((call) => call.inferenceMs)),
    };
  }
}
