import assert from "node:assert/strict";
import { beforeEach, mock, test } from "node:test";
import { CircuitBreaker } from "../src/circuit-breaker.js";
import { ModelError } from "../src/model-client.js";

const succeed = async () => ({ outputs: [], latencyMs: 50 });
const fail = async () => {
  throw new ModelError("MODEL_FAILURE", 502, "broken");
};

const modelClient = {};
let breaker;
let changes;

beforeEach(() => {
  mock.timers.reset();
  mock.timers.enable({ apis: ["Date", "setTimeout"] });
  modelClient.predict = succeed;
  changes = [];
  breaker = new CircuitBreaker({
    modelClient,
    failureThreshold: 3,
    latencyThresholdMs: 500,
    cooldownMs: 10_000,
    halfOpenPercent: 10,
    successesToClose: 2,
    onStateChange: ({ from, to, reason }) =>
      changes.push(`${from} -> ${to}: ${reason}`),
  });
});

async function call(behaviour, times = 1) {
  modelClient.predict = behaviour;
  for (let i = 0; i < times; i++) await breaker.predict([]).catch(() => {});
}

async function goHalfOpen() {
  await call(fail, 3);
  mock.timers.tick(10_000);
  assert.equal(breaker.getState(), "half-open");
}

/** Sends `count` requests and returns the positions of those let through. */
function requestsLetThrough(count) {
  return Array.from({ length: count }, (_, i) => i).filter(() => {
    try {
      breaker.checkRequest();
      return true;
    } catch (error) {
      assert.equal(error.code, "CIRCUIT_OPEN");
      return false;
    }
  });
}

test("opens after N failures in a row", async () => {
  await call(fail, 2);
  assert.equal(breaker.getState(), "closed");
  await call(fail);
  assert.equal(breaker.getState(), "open");
  assert.equal(breaker.tripCount, 1);
});

test("the status shows how close the circuit is to opening and when it last did", async () => {
  await call(fail, 2);
  assert.deepEqual(breaker.getStatus(), {
    state: "closed",
    tripCount: 0,
    consecutiveFailures: 2,
    lastOpenedAt: null,
  });
  await call(fail);
  const { state, lastOpenedAt } = breaker.getStatus();
  assert.equal(state, "open");
  assert.equal(lastOpenedAt, new Date().toISOString());
});

test("a success in between resets the count", async () => {
  await call(fail, 2);
  await call(succeed);
  await call(fail, 2);
  assert.equal(breaker.getState(), "closed");
});

test("slow calls count as failures before they end, and their answers are still returned", async () => {
  const finish = [];
  modelClient.predict = () => new Promise((resolve) => finish.push(resolve));
  const calls = [breaker.predict([]), breaker.predict([]), breaker.predict([])];

  mock.timers.tick(499);
  assert.equal(breaker.getState(), "closed");
  mock.timers.tick(1);
  assert.equal(breaker.getState(), "open");
  assert.deepEqual(changes, ["closed -> open: MODEL_SLOW"]);

  for (const resolve of finish) resolve({ outputs: ["answer"] });
  assert.deepEqual((await calls[0]).outputs, ["answer"]);
});

test("a slow call that then fails counts only once", async () => {
  let failLate;
  modelClient.predict = () =>
    new Promise((resolve, reject) => (failLate = reject));
  const slowCall = breaker.predict([]);
  mock.timers.tick(500);
  failLate(new ModelError("MODEL_TIMEOUT", 504, "too late"));
  await assert.rejects(slowCall);
  assert.equal(breaker.failures, 1);
});

test("while open, requests are rejected without calling the model", async () => {
  await call(fail, 3);
  mock.timers.tick(4000);
  assert.throws(() => breaker.checkRequest(), {
    code: "CIRCUIT_OPEN",
    status: 503,
    retryAfterSeconds: 6,
  });

  modelClient.predict = () => assert.fail("the model should not be called");
  await assert.rejects(breaker.predict([]), { code: "CIRCUIT_OPEN" });
});

test("becomes half-open only after the cooldown", async () => {
  await call(fail, 3);
  mock.timers.tick(9999);
  assert.equal(breaker.getState(), "open");
  mock.timers.tick(1);
  assert.equal(breaker.getState(), "half-open");
});

test("half-open lets a small percentage of requests through, starting with the first", async () => {
  await goHalfOpen();
  assert.deepEqual(requestsLetThrough(30), [0, 10, 20]);
});

test("half-open closes after enough successes", async () => {
  await goHalfOpen();
  await call(succeed);
  assert.equal(breaker.getState(), "half-open");
  await call(succeed);
  assert.equal(breaker.getState(), "closed");
  assert.deepEqual(requestsLetThrough(3), [0, 1, 2]);
  assert.deepEqual(changes, [
    "closed -> open: MODEL_FAILURE",
    "open -> half-open: cooldown passed",
    "half-open -> closed: model recovered",
  ]);
});

test("one failure in half-open opens the circuit again and restarts the cooldown", async () => {
  await goHalfOpen();
  await call(succeed);
  await call(fail);
  assert.equal(breaker.getState(), "open");
  assert.equal(breaker.tripCount, 2);
  mock.timers.tick(9999);
  assert.equal(breaker.getState(), "open");
});

test("after closing, it takes N new failures to open again", async () => {
  await goHalfOpen();
  await call(succeed, 2);
  await call(fail, 2);
  assert.equal(breaker.getState(), "closed");
});

test("late results from before a state change are ignored", async () => {
  let failLate;
  modelClient.predict = () =>
    new Promise((resolve, reject) => (failLate = reject));
  const lateCall = breaker.predict([]);

  await goHalfOpen();
  failLate(new ModelError("MODEL_TIMEOUT", 504, "late"));
  await assert.rejects(lateCall, { code: "MODEL_TIMEOUT" });
  assert.equal(breaker.getState(), "half-open");
});
