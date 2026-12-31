import assert from "node:assert/strict";
import { test } from "node:test";
import { findConflict } from "../src/prompt-guard.js";

const conflicts = [
  ["numbers", "Convert 10 USD to INR", "Convert 100 USD to INR"],
  ["negation", "Is this product vegan?", "Isn't this product vegan?"],
  [
    "opposites",
    "How do I enable dark mode?",
    "What are the steps to disable dark mode?",
  ],
  ["word order", "Did France beat Brazil?", "Did Brazil beat France?"],
  ["one word swapped", "Install Node.js on Windows", "Install Node.js on Mac"],
];
for (const [reason, a, b] of conflicts) {
  test(`finds a conflict: ${reason}`, () => {
    assert.equal(findConflict(a, b), reason);
    assert.equal(findConflict(b, a), reason);
  });
}

const compatible = [
  ["identical prompts", "Why is the sky blue?", "Why is the sky blue?"],
  ["case and punctuation", "why is the sky blue", "Why is the SKY blue?!"],
  [
    "rewording",
    "What is the capital of France?",
    "Which city is France's capital?",
  ],
  ["number formatting", "Convert 1,000 USD to INR", "Convert 1000 USD to INR"],
  [
    "both opposites in each prompt",
    "Should I buy or sell now?",
    "Should I buy now or sell my shares?",
  ],
];
for (const [name, a, b] of compatible) {
  test(`allows ${name}`, () => assert.equal(findConflict(a, b), null));
}
