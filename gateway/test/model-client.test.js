import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, before, beforeEach, test } from "node:test";
import { ModelClient } from "../src/model-client.js";

const inputs = [{ id: "a", prompt: "hello" }];
let answer; // how the fake backend responds, set by each test
let backend;
let client;
let calls;

before(async () => {
  backend = createServer((req, res) => answer(req, res)).listen(0);
  await new Promise((resolve) => backend.once("listening", resolve));
  const url = `http://localhost:${backend.address().port}`;
  client = new ModelClient({
    url,
    timeoutMs: 200,
    onCall: (call) => calls.push(call),
  });
});

beforeEach(() => {
  calls = [];
});

after(() => {
  backend.closeAllConnections();
  backend.close();
});

test("sends the batch, returns outputs with timings and reports the call", async () => {
  let received;
  answer = async (req, res) => {
    received = {
      method: req.method,
      url: req.url,
      body: JSON.parse((await req.toArray()).join("")),
    };
    res.end(
      JSON.stringify({
        outputs: [{ id: "a", output: "hi" }],
        queueMs: 3,
        inferenceMs: 90,
      }),
    );
  };
  const result = await client.predict(inputs);
  assert.deepEqual(received, {
    method: "POST",
    url: "/predict",
    body: { inputs },
  });
  assert.deepEqual(result.outputs, [{ id: "a", output: "hi" }]);
  assert.ok(result.latencyMs > 0);
  assert.deepEqual(calls, [
    { batchSize: 1, latencyMs: result.latencyMs, queueMs: 3, inferenceMs: 90 },
  ]);
});

test("an error status becomes MODEL_FAILURE", async () => {
  answer = (req, res) => {
    res.statusCode = 500;
    res.end("{}");
  };
  await assert.rejects(client.predict(inputs), (error) => {
    assert.equal(error.code, "MODEL_FAILURE");
    assert.equal(error.status, 502);
    assert.ok(error.latencyMs > 0);
    return true;
  });
  assert.deepEqual(
    calls.map(({ batchSize, error }) => ({ batchSize, error })),
    [{ batchSize: 1, error: "MODEL_FAILURE" }],
  );
});

test("no answer in time becomes MODEL_TIMEOUT", async () => {
  answer = () => {};
  await assert.rejects(client.predict(inputs), {
    code: "MODEL_TIMEOUT",
    status: 504,
  });
});

test("an answer that is not JSON becomes MODEL_UNAVAILABLE", async () => {
  answer = (req, res) => res.end("<html>");
  await assert.rejects(client.predict(inputs), {
    code: "MODEL_UNAVAILABLE",
    status: 502,
  });
});

test("a backend that is not running becomes MODEL_UNAVAILABLE", async () => {
  const closed = createServer().listen(0);
  await new Promise((resolve) => closed.once("listening", resolve));
  const { port } = closed.address();
  await new Promise((resolve) => closed.close(resolve));

  const offline = new ModelClient({
    url: `http://localhost:${port}`,
    timeoutMs: 5000,
  });
  await assert.rejects(offline.predict(inputs), {
    code: "MODEL_UNAVAILABLE",
    status: 502,
  });
});
