/** A failed model call. `status` is the HTTP status the gateway should answer with. */
export class ModelError extends Error {
  constructor(code, status, message, options) {
    super(message, options);
    this.code = code;
    this.status = status;
  }
}

/** Sends batches to the model backend and reports how each call went to `onCall`. */
export class ModelClient {
  constructor({ url, timeoutMs, onCall = () => {} }) {
    this.url = url;
    this.timeoutMs = timeoutMs;
    this.onCall = onCall;
  }

  async predict(inputs) {
    const startedAt = performance.now();
    const batchSize = inputs.length;
    try {
      const { outputs, queueMs, inferenceMs } = await this.callBackend(inputs);
      const timings = {
        latencyMs: performance.now() - startedAt,
        queueMs,
        inferenceMs,
      };
      this.onCall({ batchSize, ...timings });
      return { outputs, ...timings };
    } catch (error) {
      const modelError = this.toModelError(error);
      modelError.latencyMs = performance.now() - startedAt;
      this.onCall({
        batchSize,
        latencyMs: modelError.latencyMs,
        error: modelError.code,
      });
      throw modelError;
    }
  }

  async callBackend(inputs) {
    const response = await fetch(`${this.url}/predict`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ inputs }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!response.ok) {
      throw new ModelError(
        "MODEL_FAILURE",
        502,
        `Model backend answered with status ${response.status}`,
      );
    }

    const answer = await response.json();
    if (!Array.isArray(answer?.outputs)) {
      throw new ModelError(
        "MODEL_FAILURE",
        502,
        "Model backend answered without outputs",
      );
    }
    return answer;
  }

  toModelError(error) {
    if (error instanceof ModelError) return error;
    if (error.name === "TimeoutError") {
      return new ModelError(
        "MODEL_TIMEOUT",
        504,
        `Model backend did not answer within ${this.timeoutMs}ms`,
      );
    }
    return new ModelError(
      "MODEL_UNAVAILABLE",
      502,
      "Could not get a valid answer from the model backend",
      {
        cause: error,
      },
    );
  }
}
