/**
 * Measures how well the semantic cache separates prompts that mean the same from
 * prompts that only look alike. Run: npm run evaluate-cache -- [model name] [--details]
 */
import { readFile } from "node:fs/promises";
import { Embedder } from "../src/embedder.js";
import { findConflict } from "../src/prompt-guard.js";
import { similarity } from "../src/semantic-cache.js";

const THRESHOLDS = [0.7, 0.75, 0.8, 0.85, 0.9, 0.95];

const modelName =
  process.argv.slice(2).find((arg) => arg !== "--details") ??
  "Xenova/all-MiniLM-L6-v2";
const embedder = await Embedder.load(modelName);
const pairs = JSON.parse(
  await readFile(new URL("./cache-pairs.json", import.meta.url), "utf8"),
);

const scorePairs = (list) =>
  Promise.all(
    list.map(async ([a, b]) => ({
      a,
      b,
      score: similarity(await embedder.embed(a), await embedder.embed(b)),
      conflict: findConflict(a, b),
    })),
  );

const count = (scored, threshold, useGuard) =>
  scored.filter(
    ({ score, conflict }) => score >= threshold && !(useGuard && conflict),
  ).length;

console.log(`Model: ${modelName}`);
for (const [name, { same, different }] of Object.entries(pairs)) {
  const scoredSame = await scorePairs(same);
  const scoredDifferent = await scorePairs(different);

  console.log(
    `\n${name} set: ${same.length} pairs with the same meaning, ${different.length} with a different one`,
  );
  console.table(
    THRESHOLDS.map((threshold) => ({
      threshold,
      "correct hits": count(scoredSame, threshold, false),
      "wrong hits": count(scoredDifferent, threshold, false),
      "correct hits (guard)": count(scoredSame, threshold, true),
      "wrong hits (guard)": count(scoredDifferent, threshold, true),
    })),
  );

  if (process.argv.includes("--details")) {
    for (const [label, scored] of [
      ["SAME", scoredSame],
      ["DIFFERENT", scoredDifferent],
    ]) {
      for (const { a, b, score, conflict } of scored.toSorted(
        (x, y) => y.score - x.score,
      )) {
        console.log(
          `${label} ${score.toFixed(3)} ${conflict ?? "-"} | ${a} | ${b}`,
        );
      }
    }
  }
}
