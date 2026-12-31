import assert from "node:assert/strict";
import { beforeEach, mock, test } from "node:test";
import { Metrics, percentiles } from "../src/metrics.js";

const WINDOW_MS = 60_000;
let metrics;

const request = (fields) =>
  metrics.recordRequest({
    status: 200,
    cache: "miss",
    totalLatencyMs: 100,
    ...fields,
  });
const repeat = (count, action) =>
  Array.from({ length: count }, (_, i) => action(i));

beforeEach(() => {
  mock.timers.reset();
  mock.timers.enable({ apis: ["Date"] });
  metrics = new Metrics({ windowMs: WINDOW_MS });
});

test("percentiles use the nearest rank, in any order", () => {
  const values = repeat(100, (i) => 100 - i);
  assert.deepEqual(percentiles(values), {
    count: 100,
    p50: 50,
    p95: 95,
    p99: 99,
  });
  assert.deepEqual(percentiles([7]), { count: 1, p50: 7, p95: 7, p99: 7 });
});

test("percentiles ignore missing values and are null without any", () => {
  assert.deepEqual(percentiles([undefined, 5]), {
    count: 1,
    p50: 5,
    p95: 5,
    p99: 5,
  });
  assert.deepEqual(percentiles([]), {
    count: 0,
    p50: null,
    p95: null,
    p99: null,
  });
});

test("an empty report has no made-up numbers", () => {
  const { recent, sinceStart } = metrics.report();
  assert.equal(recent.requestsPerSecond, 0);
  assert.equal(sinceStart.cache.hitRate, null);
  assert.equal(sinceStart.cache.averageHitSimilarity, null);
  assert.equal(sinceStart.batches.averageSize, null);
});

test("the request rate uses the uptime until the first window is full", () => {
  mock.timers.tick(10_000);
  repeat(50, () => request());
  assert.equal(metrics.report().recent.requestsPerSecond, 5);
  mock.timers.tick(50_000 - 1);
  assert.equal(metrics.report().recent.requestsPerSecond, 0.83);
});

test("old events leave the recent part but stay in the totals", () => {
  request({ totalLatencyMs: 9000 });
  metrics.recordModelCall({ batchSize: 1, latencyMs: 9000 });
  mock.timers.tick(WINDOW_MS);
  request({ totalLatencyMs: 100 });

  const { recent, sinceStart } = metrics.report();
  assert.equal(recent.requests.total, 1);
  assert.equal(recent.latencyMs.succeeded.p99, 100);
  assert.equal(recent.model.calls, 0);
  assert.equal(sinceStart.requests.total, 2);
  assert.equal(sinceStart.model.calls, 1);
});

test("events that left the window are removed from memory", () => {
  repeat(100, () => request());
  mock.timers.tick(2 * WINDOW_MS);
  request();
  assert.equal(metrics.recentRequests.events.length, 1);
});

test("requests are counted by outcome and by error", () => {
  const failure = (code) => ({ error: { code } });
  request();
  request({ status: 503, ...failure("CIRCUIT_OPEN") });
  request({ status: 400, cache: undefined, ...failure("INVALID_REQUEST") });
  request({ status: undefined, ...failure("CLIENT_DISCONNECTED") });
  assert.deepEqual(metrics.report().sinceStart.requests, {
    total: 4,
    succeeded: 1,
    failed: 1,
    invalid: 1,
    aborted: 1,
    errors: { CIRCUIT_OPEN: 1, INVALID_REQUEST: 1, CLIENT_DISCONNECTED: 1 },
  });
});

test("failures and cache hits do not hide slow model answers", () => {
  request({ totalLatencyMs: 300 });
  request({ totalLatencyMs: 5, cache: "hit", cacheSimilarity: 1 });
  repeat(10, () => request({ status: 503, totalLatencyMs: 1 }));

  const { latencyMs } = metrics.report().recent;
  assert.equal(latencyMs.succeeded.count, 2);
  assert.equal(latencyMs.answeredByModel.p50, 300);
  assert.equal(latencyMs.answeredByCache.p50, 5);
  assert.equal(latencyMs.failed.p50, 1);
});

test("the cache report covers hit rate, similarity and saved work", () => {
  repeat(3, () => request({ cache: "hit", cacheSimilarity: 0.9 }));
  repeat(5, () => request({ cache: "hit", cacheSimilarity: 1 }));
  repeat(7, () => request({ cache: "miss" }));
  request({ cache: "stale", cacheSimilarity: 0.86 });
  request({ cache: "bypass" });
  repeat(2, () => metrics.recordModelCall({ batchSize: 4, latencyMs: 100 }));

  assert.deepEqual(metrics.report().sinceStart.cache, {
    hitRate: 0.5,
    hits: 8,
    misses: 7,
    staleServed: 1,
    bypassed: 1,
    averageHitSimilarity: 0.963,
    estimatedInferencesSaved: 8,
    estimatedModelCallsSaved: 2,
  });
});

test("model calls report batch sizes, errors and where the time went", () => {
  metrics.recordModelCall({
    batchSize: 16,
    latencyMs: 200,
    queueMs: 40,
    inferenceMs: 155,
  });
  metrics.recordModelCall({
    batchSize: 16,
    latencyMs: 210,
    queueMs: 50,
    inferenceMs: 156,
  });
  metrics.recordModelCall({
    batchSize: 1,
    latencyMs: 5000,
    error: "MODEL_TIMEOUT",
  });

  const { batches, model } = metrics.report().recent;
  assert.deepEqual(batches, { averageSize: 11, sizes: { 1: 1, 16: 2 } });
  assert.equal(model.calls, 3);
  assert.deepEqual(model.errors, { MODEL_TIMEOUT: 1 });
  assert.equal(model.latencyMs.roundTrip.p99, 210);
  assert.equal(model.latencyMs.queue.p50, 40);
  assert.equal(model.latencyMs.inference.p50, 155);
});
