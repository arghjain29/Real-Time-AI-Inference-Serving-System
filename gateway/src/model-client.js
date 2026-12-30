/** A failed model call. `status` is the HTTP status the gateway should answer with. */
export class ModelError extends Error {
  constructor(code, status, message, options) {
    super(message, options);
    this.code = code;
    this.status = status;
  }
}

/** Sends batches to the model backend and measures how long each call takes. */
export class ModelClient {
  constructor({ url, timeoutMs }) {
    this.url = url;
    this.timeoutMs = timeoutMs;
  }

  async predict(inputs) {
    const startedAt = performance.now();
    try {
      const outputs = await this.callBackend(inputs);
      return { outputs, latencyMs: performance.now() - startedAt };
    } catch (error) {
      const modelError = this.toModelError(error);
      modelError.latencyMs = performance.now() - startedAt;
      throw modelError;
    }
  }

  async callBackend(inputs) {
    const response = await fetch(`${this.url}/predict`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ inputs }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!response.ok) {
      throw new ModelError('MODEL_FAILURE', 502, `Model backend answered with status ${response.status}`);
    }

    const { outputs } = await response.json();
    if (!Array.isArray(outputs)) {
      throw new ModelError('MODEL_FAILURE', 502, 'Model backend answered without outputs');
    }
    return outputs;
  }

  toModelError(error) {
    if (error instanceof ModelError) return error;
    if (error.name === 'TimeoutError') {
      return new ModelError('MODEL_TIMEOUT', 504, `Model backend did not answer within ${this.timeoutMs}ms`);
    }
    return new ModelError('MODEL_UNAVAILABLE', 502, 'Could not get a valid answer from the model backend', {
      cause: error,
    });
  }
}
