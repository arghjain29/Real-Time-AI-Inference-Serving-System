import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { createApp } from "../src/app.js";
import { StubModel } from "../src/stub-model.js";

const noFaults = { failureRate: 0, extraLatencyMs: 0 };
const model = new StubModel(
  { baseLatencyMs: 0, perItemLatencyMs: 0, jitter: 0, maxBatchSize: 2 },
  noFaults,
);
let server;
let baseUrl;

before(async () => {
  server = createApp({ model }).listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://localhost:${server.address().port}`;
});

beforeEach(() => model.setFaults(noFaults));

after(() => server.close());

async function send(method, path, body) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

test("GET /health reports the service is up", async () => {
  const { status, body } = await send("GET", "/health");
  assert.equal(status, 200);
  assert.deepEqual(body, { status: "ok", service: "model-backend" });
});

test("POST /predict returns outputs and timings", async () => {
  const { status, body } = await send("POST", "/predict", {
    inputs: [{ id: "a", prompt: "hello" }],
  });
  assert.equal(status, 200);
  assert.deepEqual(body.outputs, [
    { id: "a", output: "Simulated answer to: hello" },
  ]);
  assert.equal(typeof body.queueMs, "number");
  assert.equal(typeof body.inferenceMs, "number");
});

const invalidBatches = {
  "missing inputs": {},
  "an empty batch": { inputs: [] },
  "a missing prompt": { inputs: [{ id: "a" }] },
  "a null input": { inputs: [null] },
  "duplicate ids": {
    inputs: [
      { id: "a", prompt: "x" },
      { id: "a", prompt: "y" },
    ],
  },
  "a batch over the limit": {
    inputs: ["a", "b", "c"].map((id) => ({ id, prompt: id })),
  },
  "malformed JSON": '{"inputs":',
};
for (const [name, body] of Object.entries(invalidBatches)) {
  test(`POST /predict rejects ${name}`, async () => {
    const res = await send("POST", "/predict", body);
    assert.equal(res.status, 400);
    assert.equal(res.body.error.code, "INVALID_REQUEST");
  });
}

test("faults can be switched on and off at runtime", async () => {
  const request = { inputs: [{ id: "a", prompt: "hello" }] };

  const changed = await send("PATCH", "/admin/faults", { failureRate: 1 });
  assert.deepEqual(changed.body, { failureRate: 1, extraLatencyMs: 0 });

  const failed = await send("POST", "/predict", request);
  assert.equal(failed.status, 500);
  assert.equal(failed.body.error.code, "MODEL_FAILURE");

  await send("PATCH", "/admin/faults", { failureRate: 0 });
  assert.equal((await send("POST", "/predict", request)).status, 200);
});

for (const body of [
  {},
  { failureRate: 2 },
  { failureRate: "1" },
  { extraLatencyMs: -1 },
  { typo: 1 },
]) {
  test(`PATCH /admin/faults rejects ${JSON.stringify(body)}`, async () => {
    assert.equal((await send("PATCH", "/admin/faults", body)).status, 400);
  });
}

test("unknown routes return a JSON 404", async () => {
  const { status, body } = await send("GET", "/nope");
  assert.equal(status, 404);
  assert.equal(body.error.code, "NOT_FOUND");
});
