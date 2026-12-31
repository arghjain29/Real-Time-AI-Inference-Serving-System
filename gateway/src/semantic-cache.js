import { findConflict } from "./prompt-guard.js";

/** Cosine similarity. The vectors already have length 1, so a dot product is enough. */
export function similarity(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
  return sum;
}

/**
 * Remembers answers and reuses them for prompts with the same meaning.
 * Expired entries are kept for a while as a fallback for when the model is down.
 * When the cache is full, the least recently used entry is dropped.
 */
export class SemanticCache {
  constructor({ embedder, threshold, ttlMs, maxStaleMs, maxEntries }) {
    this.embedder = embedder;
    this.threshold = threshold;
    this.ttlMs = ttlMs;
    this.maxStaleMs = maxStaleMs;
    this.maxEntries = maxEntries;
    this.entries = new Map(); // ordered from least to most recently used
  }

  /**
   * Returns one of:
   * - { status: 'hit', output, similarity }
   * - { status: 'miss', embedding, stale }, where `embedding` is for storing the new
   *   answer and `stale` is an expired { output, similarity }, if there is one
   * - { status: 'bypass' } when the cache is off or can't judge this prompt
   */
  async lookup(prompt) {
    if (this.maxEntries === 0) return { status: "bypass" };

    const embedding = await this.embedder.embed(prompt);
    if (!embedding) return { status: "bypass" };

    const matches = this.findMatches(prompt, embedding);
    const fresh = matches.find(({ entry }) => entry.expiresAt > Date.now());
    if (fresh) return { status: "hit", ...this.use(fresh) };

    const stale = matches[0] && this.use(matches[0]);
    return { status: "miss", embedding, stale };
  }

  store(prompt, embedding, output) {
    this.entries.delete(prompt);
    this.entries.set(prompt, {
      prompt,
      embedding,
      output,
      expiresAt: Date.now() + this.ttlMs,
    });

    if (this.entries.size > this.maxEntries) {
      const leastRecentlyUsed = this.entries.keys().next().value;
      this.entries.delete(leastRecentlyUsed);
    }
  }

  /** Returns the similar entries that pass the guard, most similar first. */
  findMatches(prompt, embedding) {
    this.removeOldEntries();
    return [...this.entries.values()]
      .map((entry) => ({
        entry,
        score: similarity(embedding, entry.embedding),
      }))
      .filter(
        ({ entry, score }) =>
          score >= this.threshold && !findConflict(prompt, entry.prompt),
      )
      .toSorted((a, b) => b.score - a.score);
  }

  removeOldEntries() {
    const now = Date.now();
    for (const [prompt, { expiresAt }] of this.entries) {
      if (expiresAt + this.maxStaleMs <= now) this.entries.delete(prompt);
    }
  }

  /** Marks the matched entry as most recently used and returns its answer. */
  use({ entry, score }) {
    this.entries.delete(entry.prompt);
    this.entries.set(entry.prompt, entry);
    return { output: entry.output, similarity: score };
  }
}
