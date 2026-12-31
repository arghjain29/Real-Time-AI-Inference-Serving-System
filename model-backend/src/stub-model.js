import { setTimeout as delay } from "node:timers/promises";

export class ModelFailure extends Error {}

/**
 * Simulates one GPU. Batches wait in a queue and a runner processes them one at a time.
 * Each batch costs a fixed overhead plus a small amount per item.
 */
export class StubModel {
  constructor(settings, faults, { random = Math.random, sleep = delay } = {}) {
    this.settings = settings;
    this.maxBatchSize = settings.maxBatchSize;
    this.faults = faults;
    this.random = random;
    this.sleep = sleep;

    this.queue = [];
    this.isRunning = false;
  }

  setFaults(changes) {
    this.faults = { ...this.faults, ...changes };
    return this.faults;
  }

  /** Adds a batch to the queue. The promise settles once the runner has processed it. */
  predict(inputs, { signal } = {}) {
    return new Promise((resolve, reject) => {
      this.queue.push({
        inputs,
        signal,
        resolve,
        reject,
        queuedAt: performance.now(),
      });
      this.startRunner();
    });
  }

  /** Processes batches from the front of the queue until it is empty. */
  async startRunner() {
    if (this.isRunning) return;
    this.isRunning = true;

    while (this.queue.length > 0) {
      const job = this.queue.shift();

      if (job.signal?.aborted) {
        job.reject(job.signal.reason);
        continue;
      }

      try {
        job.resolve(await this.runBatch(job));
      } catch (error) {
        job.reject(error);
      }
    }

    this.isRunning = false;
  }

  async runBatch({ inputs, queuedAt }) {
    // Read the faults once so changing them mid-batch only affects later batches.
    const { failureRate, extraLatencyMs } = this.faults;
    const startedAt = performance.now();

    await this.sleep(this.sampleLatency(inputs.length) + extraLatencyMs);

    // This is like a GPU out-of-memory error, a failure loses the whole batch.
    if (this.random() < failureRate) {
      throw new ModelFailure("Simulated model failure");
    }

    return {
      outputs: inputs.map(({ id, prompt }) => ({
        id,
        output: `Simulated answer to: ${prompt}`,
      })),
      queueMs: startedAt - queuedAt,
      inferenceMs: performance.now() - startedAt,
    };
  }

  sampleLatency(batchSize) {
    const { baseLatencyMs, perItemLatencyMs, jitter } = this.settings;
    const normalLatency = baseLatencyMs + perItemLatencyMs * batchSize;
    const randomChange = (this.random() * 2 - 1) * jitter; // between -jitter and +jitter
    return normalLatency * (1 + randomChange);
  }
}
