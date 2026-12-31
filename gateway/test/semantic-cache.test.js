import assert from "node:assert/strict";
import { beforeEach, mock, test } from "node:test";
import { SemanticCache } from "../src/semantic-cache.js";

/** Unit vector at an angle, so two prompts' similarity is the cosine of the angle between them. */
const atAngle = (degrees) => [
  Math.cos((degrees * Math.PI) / 180),
  Math.sin((degrees * Math.PI) / 180),
];

const embeddings = {
  "reset my password please": atAngle(0),
  "forgot password, need new login": atAngle(20), // 0.94 similar to the first
  "password help for my locked account": atAngle(35), // 0.82 similar to the first
  "weather in Delhi": atAngle(90),
  "pay 10 dollars": atAngle(180),
  "pay 100 dollars": atAngle(181),
};
const embedder = { embed: async (prompt) => embeddings[prompt] ?? null };

let cache;

async function store(prompt, output) {
  cache.store(prompt, await embedder.embed(prompt), output);
}

beforeEach(() => {
  mock.timers.reset();
  mock.timers.enable({ apis: ["Date"] });
  cache = new SemanticCache({
    embedder,
    threshold: 0.85,
    ttlMs: 1000,
    maxStaleMs: 5000,
    maxEntries: 2,
  });
});

test("a new prompt is a miss and returns its embedding", async () => {
  assert.deepEqual(await cache.lookup("weather in Delhi"), {
    status: "miss",
    embedding: embeddings["weather in Delhi"],
    stale: undefined,
  });
});

test("a differently worded prompt above the threshold is a hit", async () => {
  await store("reset my password please", "answer");
  const result = await cache.lookup("forgot password, need new login");
  assert.equal(result.status, "hit");
  assert.equal(result.output, "answer");
  assert.equal(result.similarity.toFixed(2), "0.94");
});

test("a prompt below the threshold is a miss", async () => {
  await store("reset my password please", "answer");
  assert.equal(
    (await cache.lookup("password help for my locked account")).status,
    "miss",
  );
});

test("the most similar entry wins", async () => {
  await store("forgot password, need new login", "close");
  await store("reset my password please", "exact");
  assert.equal(
    (await cache.lookup("reset my password please")).output,
    "exact",
  );
});

test("the guard blocks a very similar prompt with a different number", async () => {
  await store("pay 10 dollars", "answer");
  assert.equal((await cache.lookup("pay 100 dollars")).status, "miss");
});

test("entries expire, and being used does not extend their life", async () => {
  await store("weather in Delhi", "sunny");
  mock.timers.tick(999);
  assert.equal((await cache.lookup("weather in Delhi")).status, "hit");
  mock.timers.tick(1);
  assert.equal((await cache.lookup("weather in Delhi")).status, "miss");
});

test("an expired answer is offered as stale until it is too old", async () => {
  await store("weather in Delhi", "sunny");
  mock.timers.tick(5999);
  assert.equal((await cache.lookup("weather in Delhi")).stale.output, "sunny");
  mock.timers.tick(1);
  assert.equal((await cache.lookup("weather in Delhi")).stale, undefined);
  assert.equal(cache.entries.size, 0);
});

test("a fresh answer is preferred over a more similar expired one", async () => {
  await store("reset my password please", "expired");
  mock.timers.tick(1000);
  await store("forgot password, need new login", "fresh");
  const result = await cache.lookup("reset my password please");
  assert.equal(result.status, "hit");
  assert.equal(result.output, "fresh");
});

test("when full, the least recently used entry is dropped", async () => {
  await store("reset my password please", "A");
  await store("weather in Delhi", "B");
  await cache.lookup("reset my password please");
  await store("pay 10 dollars", "C");

  assert.equal((await cache.lookup("reset my password please")).status, "hit");
  assert.equal((await cache.lookup("weather in Delhi")).status, "miss");
  assert.equal((await cache.lookup("pay 10 dollars")).status, "hit");
});

test("storing the same prompt again replaces its answer", async () => {
  await store("weather in Delhi", "sunny");
  await store("weather in Delhi", "rainy");
  assert.equal(cache.entries.size, 1);
  assert.equal((await cache.lookup("weather in Delhi")).output, "rainy");
});

test("prompts that cannot be embedded bypass the cache", async () => {
  assert.deepEqual(await cache.lookup("unknown symbols"), { status: "bypass" });
});

test("a max size of 0 turns the cache off", async () => {
  cache = new SemanticCache({
    embedder,
    threshold: 0.85,
    ttlMs: 1000,
    maxStaleMs: 5000,
    maxEntries: 0,
  });
  assert.deepEqual(await cache.lookup("weather in Delhi"), {
    status: "bypass",
  });
});
