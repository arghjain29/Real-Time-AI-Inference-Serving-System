import { ModelError } from "./model-client.js";

/**
 * Wraps the model client and stops calling a model that keeps failing.
 * - closed: everything goes through; too many failures in a row open the circuit
 * - open: everything is rejected until the cooldown has passed
 * - half-open: a small share of requests goes through; enough successes in a row
 *   close the circuit, a single failure opens it again
 *
 * A failure is a model call (one batch) that fails or takes too long.
 */
export class CircuitBreaker {
  constructor({
    modelClient,
    failureThreshold,
    latencyThresholdMs,
    cooldownMs,
    halfOpenPercent,
    successesToClose,
    onStateChange = () => {},
  }) {
    this.modelClient = modelClient;
    this.failureThreshold = failureThreshold;
    this.latencyThresholdMs = latencyThresholdMs;
    this.cooldownMs = cooldownMs;
    this.probeEvery = Math.round(100 / halfOpenPercent);
    this.successesToClose = successesToClose;
    this.onStateChange = onStateChange;

    this.state = "closed";
    this.period = 0; // goes up with every state change
    this.tripCount = 0;
    this.openedAt = null;
    this.resetCounters();
  }

  getState() {
    if (
      this.state === "open" &&
      Date.now() - this.openedAt >= this.cooldownMs
    ) {
      this.changeState("half-open", "cooldown passed");
    }
    return this.state;
  }

  getStatus() {
    return {
      state: this.getState(),
      tripCount: this.tripCount,
      consecutiveFailures: this.failures,
      lastOpenedAt:
        this.openedAt === null ? null : new Date(this.openedAt).toISOString(),
    };
  }

  /** Throws if a new request must not go to the model right now. */
  checkRequest() {
    const state = this.getState();
    if (state === "closed") return;
    if (state === "half-open") {
      const isProbe = this.halfOpenRequests % this.probeEvery === 0;
      this.halfOpenRequests += 1;
      if (isProbe) return;
    }
    throw this.createOpenError();
  }

  /** Sends a batch to the model and learns from the result. */
  async predict(inputs) {
    // The circuit may have opened while these requests were waiting for their batch.
    if (this.getState() === "open") throw this.createOpenError();

    const { period } = this;
    let isRecorded = false;
    const recordOnce = (failure) => {
      if (isRecorded) return;
      isRecorded = true;
      this.recordResult(period, failure);
    };

    // Counts a slow call as soon as it passes the threshold, without waiting for it to end.
    const slowTimer = setTimeout(
      () => recordOnce("MODEL_SLOW"),
      this.latencyThresholdMs,
    );
    try {
      const result = await this.modelClient.predict(inputs);
      recordOnce(null);
      return result;
    } catch (error) {
      recordOnce(error.code ?? error.message);
      throw error;
    } finally {
      clearTimeout(slowTimer);
    }
  }

  recordResult(period, failure) {
    // A call that started before the last state change says nothing about the current state.
    if (period !== this.period) return;

    if (failure) {
      this.failures += 1;
      const limit = this.state === "half-open" ? 1 : this.failureThreshold;
      if (this.failures >= limit) this.changeState("open", failure);
      return;
    }
    this.failures = 0;
    this.successes += 1;
    if (this.state === "half-open" && this.successes >= this.successesToClose) {
      this.changeState("closed", "model recovered");
    }
  }

  changeState(to, reason) {
    const from = this.state;
    this.state = to;
    this.period += 1;
    this.resetCounters();
    if (to === "open") {
      this.openedAt = Date.now();
      this.tripCount += 1;
    }
    this.onStateChange({ from, to, reason });
  }

  resetCounters() {
    this.failures = 0;
    this.successes = 0;
    this.halfOpenRequests = 0;
  }

  createOpenError() {
    const error = new ModelError(
      "CIRCUIT_OPEN",
      503,
      "The model is temporarily unavailable, please retry later",
    );
    const remainingMs = this.openedAt + this.cooldownMs - Date.now();
    error.retryAfterSeconds = Math.max(1, Math.ceil(remainingMs / 1000));
    return error;
  }
}
