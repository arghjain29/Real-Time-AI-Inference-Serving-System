import assert from "node:assert/strict";
import { test } from "node:test";
import { ModelFailure, StubModel } from "../src/stub-model.js";

const settings = {
  baseLatencyMs: 80,
  perItemLatencyMs: 5,
  jitter: 0.5,
  maxBatchSize: 32,
};
const noFaults = { failureRate: 0, extraLatencyMs: 0 };
const batch = (size) =>
  Array.from({ length: size }, (_, i) => ({
    id: `r${i}`,
    prompt: `prompt ${i}`,
  }));

/** Records requested sleeps instead of waiting. `random` of 0.5 means no jitter. */
function createModel({ faults = noFaults, random = 0.5 } = {}) {
  const sleeps = [];
  const model = new StubModel(settings, faults, {
    random: () => random,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
  });
  return { model, sleeps };
}

test("each input gets its own output", async () => {
  const { outputs } = await createModel().model.predict(batch(3));
  assert.deepEqual(outputs, [
    { id: "r0", output: "Simulated answer to: prompt 0" },
    { id: "r1", output: "Simulated answer to: prompt 1" },
    { id: "r2", output: "Simulated answer to: prompt 2" },
  ]);
});

test("a batch costs a fixed overhead plus a little per item", async () => {
  const { model, sleeps } = createModel();
  await model.predict(batch(1));
  await model.predict(batch(8));
  assert.deepEqual(sleeps, [85, 120]);
});

test("jitter spreads latency around the expected value", async () => {
  const fast = createModel({ random: 0 });
  const slow = createModel({ random: 1 });
  await fast.model.predict(batch(4));
  await slow.model.predict(batch(4));
  assert.deepEqual([fast.sleeps, slow.sleeps], [[50], [150]]);
});

test("extra latency is added on top", async () => {
  const { model, sleeps } = createModel({
    faults: { failureRate: 0, extraLatencyMs: 1000 },
  });
  await model.predict(batch(4));
  assert.deepEqual(sleeps, [1100]);
});

test("batches run one at a time, in arrival order", async () => {
  const finished = [];
  let running = 0;
  const model = new StubModel(settings, noFaults, {
    sleep: async () => {
      running += 1;
      assert.equal(running, 1);
      await new Promise(setImmediate);
      running -= 1;
    },
  });
  await Promise.all(
    ["a", "b", "c"].map(async (id) => {
      await model.predict([{ id, prompt: id }]);
      finished.push(id);
    }),
  );
  assert.deepEqual(finished, ["a", "b", "c"]);
});

test("a failed batch rejects and the next one still runs", async () => {
  const { model } = createModel({
    faults: { failureRate: 1, extraLatencyMs: 0 },
  });
  await assert.rejects(model.predict(batch(1)), ModelFailure);
  model.setFaults({ failureRate: 0 });
  assert.equal((await model.predict(batch(1))).outputs.length, 1);
});

test("a batch aborted while queued never reaches the model", async () => {
  const { model, sleeps } = createModel();
  const caller = new AbortController();
  const first = model.predict(batch(1));
  const second = model.predict(batch(1), { signal: caller.signal });
  const secondIsDropped = assert.rejects(second, { name: "AbortError" });
  caller.abort();
  await first;
  await secondIsDropped;
  assert.equal(sleeps.length, 1);
});
