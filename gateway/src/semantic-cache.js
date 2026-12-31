import { findConflict } from './prompt-guard.js';

/** Cosine similarity. The vectors already have length 1, so a dot product is enough. */
export function similarity(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
  return sum;
}

/**
 * Remembers answers and reuses them for prompts with the same meaning.
 * Entries expire after a fixed time, and the least recently used one is dropped when full.
 */
export class SemanticCache {
  constructor({ embedder, threshold, ttlMs, maxEntries }) {
    this.embedder = embedder;
    this.threshold = threshold;
    this.ttlMs = ttlMs;
    this.maxEntries = maxEntries;
    this.entries = new Map(); // ordered from least to most recently used
  }

  /**
   * Returns one of:
   * - { status: 'hit', output, similarity }
   * - { status: 'miss', embedding }, to be passed to `store` with the new answer
   * - { status: 'bypass' } when the cache is off or can't judge this prompt
   */
  async lookup(prompt) {
    if (this.maxEntries === 0) return { status: 'bypass' };

    const embedding = await this.embedder.embed(prompt);
    if (!embedding) return { status: 'bypass' };

    const match = this.findBestMatch(prompt, embedding);
    if (!match) return { status: 'miss', embedding };

    this.markAsUsed(match.entry);
    return { status: 'hit', output: match.entry.output, similarity: match.score };
  }

  store(prompt, embedding, output) {
    this.entries.delete(prompt);
    this.entries.set(prompt, { prompt, embedding, output, expiresAt: Date.now() + this.ttlMs });

    if (this.entries.size > this.maxEntries) {
      const leastRecentlyUsed = this.entries.keys().next().value;
      this.entries.delete(leastRecentlyUsed);
    }
  }

  /** Returns the most similar entry that passes the guard, or undefined. */
  findBestMatch(prompt, embedding) {
    this.removeExpired();
    return [...this.entries.values()]
      .map((entry) => ({ entry, score: similarity(embedding, entry.embedding) }))
      .filter(({ score }) => score >= this.threshold)
      .toSorted((a, b) => b.score - a.score)
      .find(({ entry }) => !findConflict(prompt, entry.prompt));
  }

  removeExpired() {
    const now = Date.now();
    for (const [prompt, { expiresAt }] of this.entries) {
      if (expiresAt <= now) this.entries.delete(prompt);
    }
  }

  markAsUsed(entry) {
    this.entries.delete(entry.prompt);
    this.entries.set(entry.prompt, entry);
  }
}
