/** Uses the real embedding model, which is downloaded (23 MB) on the first run. */
import assert from "node:assert/strict";
import { before, test } from "node:test";
import { Embedder } from "../src/embedder.js";
import { SemanticCache } from "../src/semantic-cache.js";

let embedder;

before(async () => {
  embedder = await Embedder.load("Xenova/all-MiniLM-L6-v2");
});

test("the cache matches meaning, not just exact text", async () => {
  const cache = new SemanticCache({
    embedder,
    threshold: 0.85,
    ttlMs: 60_000,
    maxStaleMs: 0,
    maxEntries: 10,
  });
  const { embedding } = await cache.lookup("What is the capital of France?");
  cache.store("What is the capital of France?", embedding, "Paris");

  const reworded = await cache.lookup("Which city is France's capital?");
  assert.equal(reworded.status, "hit");
  assert.equal(reworded.output, "Paris");

  assert.equal(
    (await cache.lookup("What is the capital of Germany?")).status,
    "miss",
  );
  assert.equal((await cache.lookup("How do I boil an egg?")).status, "miss");
});

test("texts the model cannot fully see are not embedded", async () => {
  assert.equal(await embedder.embed("I feel 😀"), null);
  assert.equal(await embedder.embed("word ".repeat(300)), null);
  assert.equal((await embedder.embed("word ".repeat(200))).length, 384);
});
