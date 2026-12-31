import { randomUUID } from "node:crypto";
import { ModelError } from "./model-client.js";

/**
 * Groups single requests into batches for the model. A batch is sent when:
 * - it is full, or
 * - its time window has closed and the model is free. While the model is busy,
 *   the batch keeps filling instead of joining a queue at the model.
 */
export class Batcher {
  constructor({ modelClient, windowMs, maxSize, maxInFlight }) {
    this.modelClient = modelClient;
    this.windowMs = windowMs;
    this.maxSize = maxSize;
    this.maxInFlight = maxInFlight;

    this.waiting = [];
    this.windowTimer = null;
    this.windowClosed = false;
    this.inFlight = 0;
  }

  /** Adds one request to the current batch and resolves with that request's own result. */
  predict(id, prompt) {
    return new Promise((resolve, reject) => {
      this.waiting.push({ id, prompt, resolve, reject });

      if (this.waiting.length >= this.maxSize) {
        this.sendBatch();
      } else if (this.waiting.length === 1) {
        this.windowTimer = setTimeout(() => {
          this.windowClosed = true;
          this.sendIfReady();
        }, this.windowMs);
      }
    });
  }

  getStatus() {
    return {
      requestsWaiting: this.waiting.length,
      batchesInFlight: this.inFlight,
    };
  }

  sendIfReady() {
    if (this.windowClosed && this.inFlight < this.maxInFlight) this.sendBatch();
  }

  async sendBatch() {
    const batch = this.waiting;
    this.waiting = [];
    clearTimeout(this.windowTimer);
    this.windowClosed = false;

    const details = { batchId: randomUUID(), batchSize: batch.length };
    this.inFlight += 1;
    try {
      const inputs = batch.map(({ id, prompt }) => ({ id, prompt }));
      const { outputs, ...timings } = await this.modelClient.predict(inputs);
      this.deliver(batch, outputs, { ...details, ...timings });
    } catch (error) {
      Object.assign(error, details);
      for (const request of batch) request.reject(error);
    } finally {
      this.inFlight -= 1;
      this.sendIfReady();
    }
  }

  /** Matches outputs to requests by ID, so the order of the outputs doesn't matter. */
  deliver(batch, outputs, details) {
    const outputById = new Map(outputs.map(({ id, output }) => [id, output]));
    for (const { id, resolve, reject } of batch) {
      if (outputById.has(id)) {
        resolve({ output: outputById.get(id), ...details });
      } else {
        const error = new ModelError(
          "MODEL_FAILURE",
          502,
          "Model backend returned no output for this request",
        );
        reject(Object.assign(error, details));
      }
    }
  }
}
