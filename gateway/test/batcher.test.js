import assert from "node:assert/strict";
import { beforeEach, mock, test } from "node:test";
import { Batcher } from "../src/batcher.js";

/** A model whose batches finish only when the test says so. */
function createFakeModel() {
  const calls = [];
  return {
    calls,
    sizes: () => calls.map((call) => call.inputs.length),
    predict: (inputs) =>
      new Promise((resolve, reject) => {
        const answer = inputs.map(({ id, prompt }) => ({
          id,
          output: `echo: ${prompt}`,
        }));
        calls.push({
          inputs,
          finish: (outputs = answer) => resolve({ outputs, latencyMs: 100 }),
          fail: reject,
        });
      }),
  };
}

const settle = () => new Promise(setImmediate);

let model;
let batcher;

/** Adds `count` requests and returns their promises. */
const add = (count, prefix = "r") =>
  Array.from({ length: count }, (_, i) =>
    batcher.predict(`${prefix}${i}`, `${prefix} prompt ${i}`),
  );

beforeEach(() => {
  mock.timers.reset();
  mock.timers.enable({ apis: ["setTimeout"] });
  model = createFakeModel();
  batcher = new Batcher({
    modelClient: model,
    windowMs: 50,
    maxSize: 4,
    maxInFlight: 1,
  });
});

test("requests within the window go out as one batch when it closes", () => {
  add(1);
  mock.timers.tick(30);
  add(2);
  mock.timers.tick(19);
  assert.deepEqual(model.sizes(), []);
  mock.timers.tick(1);
  assert.deepEqual(model.sizes(), [3]);
});

test("a full batch goes out immediately, even while the model is busy", () => {
  add(4);
  assert.deepEqual(model.sizes(), [4]);
  add(4);
  assert.deepEqual(model.sizes(), [4, 4]);
});

test("each request gets its own output, whatever order the model answers in", async () => {
  const requests = add(3);
  mock.timers.tick(50);
  const [{ inputs, finish }] = model.calls;
  finish(
    inputs
      .map(({ id, prompt }) => ({ id, output: `echo: ${prompt}` }))
      .reverse(),
  );

  const results = await Promise.all(requests);
  assert.deepEqual(
    results.map((result) => result.output),
    ["echo: r prompt 0", "echo: r prompt 1", "echo: r prompt 2"],
  );
  assert.equal(new Set(results.map((result) => result.batchId)).size, 1);
  assert.equal(results[0].batchSize, 3);
  assert.equal(results[0].latencyMs, 100);
});

test("requests arriving mid-flight fill the next batch until the model is free", async () => {
  add(1, "first");
  mock.timers.tick(50);
  add(1, "second");
  mock.timers.tick(50);
  add(1, "third");
  assert.deepEqual(model.sizes(), [1]);

  model.calls[0].finish();
  await settle();
  assert.deepEqual(model.sizes(), [1, 2]);
});

test("a free model does not cut the window short", async () => {
  add(1, "first");
  mock.timers.tick(50);
  add(1, "second");
  model.calls[0].finish();
  await settle();
  assert.deepEqual(model.sizes(), [1]);
  mock.timers.tick(50);
  assert.deepEqual(model.sizes(), [1, 1]);
});

test("sending a full batch cancels its window, so the next batch gets a full one", () => {
  add(1);
  mock.timers.tick(40);
  add(3);
  model.calls[0].finish();
  add(1, "next");
  mock.timers.tick(49);
  assert.deepEqual(model.sizes(), [4]);
});

test("a failed batch rejects all of its requests, and the next batch still works", async () => {
  const requests = add(2);
  mock.timers.tick(50);
  model.calls[0].fail(new Error("model broke"));
  const results = await Promise.allSettled(requests);
  assert.deepEqual(
    results.map((result) => result.reason.message),
    ["model broke", "model broke"],
  );
  assert.equal(results[0].reason.batchSize, 2);
  assert.ok(results[0].reason.batchId);

  const [next] = add(1);
  mock.timers.tick(50);
  model.calls[1].finish();
  assert.equal((await next).output, "echo: r prompt 0");
});

test("a missing output fails only the request it belongs to", async () => {
  const requests = add(2);
  mock.timers.tick(50);
  model.calls[0].finish([{ id: "r1", output: "ok" }]);
  const [missing, answered] = await Promise.allSettled(requests);
  assert.equal(missing.reason.code, "MODEL_FAILURE");
  assert.equal(answered.value.output, "ok");
});

test("a max size of 1 turns batching off", () => {
  batcher = new Batcher({
    modelClient: model,
    windowMs: 50,
    maxSize: 1,
    maxInFlight: 1,
  });
  add(3);
  assert.deepEqual(model.sizes(), [1, 1, 1]);
});
