import assert from "node:assert/strict";
import { once } from "node:events";
import { after, before, beforeEach, test } from "node:test";
import pino from "pino";
import { createApp } from "../src/app.js";
import { Metrics } from "../src/metrics.js";
import { ModelError } from "../src/model-client.js";

const echo = async (id, prompt) => ({
  output: `echo: ${prompt}`,
  batchId: "batch-1",
  batchSize: 3,
  latencyMs: 12.34,
  queueMs: 2,
  inferenceMs: 10,
});
const batcher = {
  predict: echo,
  getStatus: () => ({ requestsWaiting: 0, batchesInFlight: 0 }),
};
const miss = async () => ({ status: "miss", embedding: [1] });
const cache = { lookup: miss, entries: new Map() };
const breaker = {
  getState: () => "closed",
  getStatus: () => ({ state: "closed", tripCount: 0 }),
};
const metrics = new Metrics({ windowMs: 60_000 });
let stored = [];

let logs = [];
const logger = pino({}, { write: (line) => logs.push(JSON.parse(line)) });

let server;
let baseUrl;

before(async () => {
  server = createApp({ batcher, breaker, cache, logger, metrics }).listen(0);
  await once(server, "listening");
  baseUrl = `http://localhost:${server.address().port}`;
});

beforeEach(() => {
  logs = [];
  batcher.predict = echo;
  cache.lookup = miss;
  breaker.checkRequest = () => {};
  stored = [];
  cache.store = (...args) => stored.push(args);
});

after(() => server.close());

const infer = (body, options) =>
  fetch(`${baseUrl}/infer`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
    ...options,
  });

/** The log line is written just after the response is sent, so wait for it. */
async function nextLog() {
  while (logs.length === 0) await new Promise(setImmediate);
  assert.equal(logs.length, 1);
  return logs[0];
}

test("GET /health reports the service is up", async () => {
  const res = await fetch(`${baseUrl}/health`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { status: "ok", service: "gateway" });
});

test("POST /infer returns the model output and logs the request", async () => {
  const res = await infer({ prompt: "hello" });
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(body.output, "echo: hello");
  assert.equal(res.headers.get("x-request-id"), body.requestId);

  const log = await nextLog();
  assert.equal(log.requestId, body.requestId);
  assert.equal(log.status, 200);
  assert.equal(log.cache, "miss");
  assert.equal(log.batchId, "batch-1");
  assert.equal(log.batchSize, 3);
  assert.equal(log.modelLatencyMs, 12.3);
  assert.equal(log.modelQueueLatencyMs, 2);
  assert.equal(log.modelInferenceLatencyMs, 10);
  assert.equal(typeof log.totalLatencyMs, "number");
  assert.equal(log.error, undefined);
});

test("GET /metrics counts requests and shows the state of every part", async () => {
  const getMetrics = async () => (await fetch(`${baseUrl}/metrics`)).json();
  const { sinceStart: earlier } = await getMetrics();
  await infer({ prompt: "hello" });
  await nextLog();

  const report = await getMetrics();
  assert.equal(report.sinceStart.requests.total, earlier.requests.total + 1);
  assert.equal(report.sinceStart.cache.misses, earlier.cache.misses + 1);
  assert.deepEqual(report.now, {
    requestsWaiting: 0,
    batchesInFlight: 0,
    cacheEntries: 0,
  });
  assert.deepEqual(report.circuitBreaker, { state: "closed", tripCount: 0 });
});

test("the response does not reveal that the request was batched", async () => {
  const res = await infer({ prompt: "hello" });
  assert.deepEqual(Object.keys(await res.json()), ["requestId", "output"]);
});

test("a cache hit is answered without calling the model", async () => {
  cache.lookup = async () => ({
    status: "hit",
    output: "cached answer",
    similarity: 0.91,
  });
  batcher.predict = () => assert.fail("the model should not be called");
  const res = await infer({ prompt: "hello" });
  assert.equal((await res.json()).output, "cached answer");
  assert.equal(res.headers.get("x-cache"), "hit");

  const log = await nextLog();
  assert.equal(log.cache, "hit");
  assert.equal(log.cacheSimilarity, 0.91);
  assert.equal(log.modelLatencyMs, undefined);
});

test("a miss stores the new answer", async () => {
  await infer({ prompt: "hello" });
  assert.deepEqual(stored, [["hello", [1], "echo: hello"]]);
});

test("failed answers and bypassed prompts are not stored", async () => {
  batcher.predict = async () => {
    throw new ModelError("MODEL_FAILURE", 502, "broken");
  };
  await infer({ prompt: "hello" });
  batcher.predict = echo;
  cache.lookup = async () => ({ status: "bypass" });
  await infer({ prompt: "hello" });
  assert.deepEqual(stored, []);
});

function openCircuit() {
  batcher.predict = () => assert.fail("the model should not be called");
  breaker.checkRequest = () => {
    throw Object.assign(new ModelError("CIRCUIT_OPEN", 503, "try later"), {
      retryAfterSeconds: 7,
    });
  };
}

test("an open circuit rejects at once and says when to retry", async () => {
  openCircuit();
  const res = await infer({ prompt: "hello" });
  assert.equal(res.status, 503);
  assert.equal(res.headers.get("retry-after"), "7");
  assert.equal((await res.json()).error.code, "CIRCUIT_OPEN");
  assert.equal((await nextLog()).error.code, "CIRCUIT_OPEN");
});

test("an open circuit still serves cached answers", async () => {
  openCircuit();
  cache.lookup = async () => ({
    status: "hit",
    output: "cached answer",
    similarity: 0.91,
  });
  const res = await infer({ prompt: "hello" });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).output, "cached answer");
});

test("an expired answer is served when the model is unavailable, and the log says why", async () => {
  openCircuit();
  cache.lookup = async () => ({
    status: "miss",
    embedding: [1],
    stale: { output: "old answer", similarity: 0.9 },
  });
  const res = await infer({ prompt: "hello" });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("x-cache"), "stale");
  assert.equal((await res.json()).output, "old answer");

  const log = await nextLog();
  assert.equal(log.cache, "stale");
  assert.equal(log.error.code, "CIRCUIT_OPEN");
  assert.deepEqual(stored, []);
});

test("a broken cache does not fail the request", async () => {
  cache.lookup = async () => {
    throw new Error("embedding failed");
  };
  const res = await infer({ prompt: "hello" });
  assert.equal((await res.json()).output, "echo: hello");
  const log = await nextLog();
  assert.equal(log.cache, "bypass");
  assert.equal(log.cacheError, "embedding failed");
});

test("prompts are not written to the logs", async () => {
  await infer({ prompt: "my secret" });
  assert.ok(!JSON.stringify(await nextLog()).includes("my secret"));
});

test("every request gets a different ID", async () => {
  const [a, b] = await Promise.all([
    infer({ prompt: "x" }),
    infer({ prompt: "x" }),
  ]);
  assert.notEqual(a.headers.get("x-request-id"), b.headers.get("x-request-id"));
});

const invalidBodies = {
  "a missing prompt": {},
  "a blank prompt": { prompt: "  " },
  "a prompt that is not text": { prompt: 5 },
  "a prompt that is too long": { prompt: "x".repeat(8001) },
  "malformed JSON": '{"prompt":',
};
for (const [name, body] of Object.entries(invalidBodies)) {
  test(`POST /infer rejects and logs ${name}`, async () => {
    const res = await infer(body);
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error.code, "INVALID_REQUEST");
    assert.equal((await nextLog()).error.code, "INVALID_REQUEST");
  });
}

test("a model error is returned and logged with its latency", async () => {
  batcher.predict = async () => {
    throw Object.assign(new ModelError("MODEL_TIMEOUT", 504, "too slow"), {
      latencyMs: 200,
      batchId: "batch-2",
    });
  };
  const res = await infer({ prompt: "hello" });
  const body = await res.json();
  assert.equal(res.status, 504);
  assert.deepEqual(body.error, { code: "MODEL_TIMEOUT", message: "too slow" });

  const log = await nextLog();
  assert.equal(log.requestId, body.requestId);
  assert.equal(log.error.code, "MODEL_TIMEOUT");
  assert.equal(log.modelLatencyMs, 200);
  assert.equal(log.batchId, "batch-2");
});

test("an unexpected error hides its details from the client but logs them", async () => {
  batcher.predict = async () => {
    throw new Error("internal detail");
  };
  const res = await infer({ prompt: "hello" });
  assert.equal(res.status, 500);
  assert.ok(!(await res.text()).includes("internal detail"));
  assert.match((await nextLog()).error.stack, /internal detail/);
});

test("a client that disconnects is logged", async () => {
  let finishModel;
  batcher.predict = () => new Promise((resolve) => (finishModel = resolve));
  await assert.rejects(
    infer({ prompt: "hello" }, { signal: AbortSignal.timeout(100) }),
  );
  assert.equal((await nextLog()).error.code, "CLIENT_DISCONNECTED");
  finishModel(await echo("a", "late"));
});

test("unknown routes return a JSON 404", async () => {
  const res = await fetch(`${baseUrl}/nope`);
  assert.equal(res.status, 404);
  assert.equal((await res.json()).error.code, "NOT_FOUND");
});
