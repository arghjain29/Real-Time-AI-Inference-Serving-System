function readNumber(name, fallback, { min, max = Infinity, integer = false }) {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;

  const value = Number(raw);
  if (
    !Number.isFinite(value) ||
    value < min ||
    value > max ||
    (integer && !Number.isInteger(value))
  ) {
    const type = integer ? "an integer" : "a number";
    const range =
      max === Infinity ? `of at least ${min}` : `between ${min} and ${max}`;
    throw new Error(`${name} must be ${type} ${range}, got "${raw}"`);
  }
  return value;
}

export const config = {
  port: readNumber("MODEL_BACKEND_PORT", 4000, {
    min: 1,
    max: 65535,
    integer: true,
  }),
  model: {
    baseLatencyMs: readNumber("MODEL_BASE_LATENCY_MS", 80, { min: 0 }),
    perItemLatencyMs: readNumber("MODEL_PER_ITEM_LATENCY_MS", 5, { min: 0 }),
    jitter: readNumber("MODEL_LATENCY_JITTER", 0.15, { min: 0, max: 1 }),
    maxBatchSize: readNumber("MODEL_MAX_BATCH_SIZE", 32, {
      min: 1,
      integer: true,
    }),
  },
  faults: {
    failureRate: readNumber("MODEL_FAILURE_RATE", 0, { min: 0, max: 1 }),
    extraLatencyMs: readNumber("MODEL_EXTRA_LATENCY_MS", 0, {
      min: 0,
      max: 60_000,
    }),
  },
};
