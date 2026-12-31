function readNumber(name, fallback, { min, max }) {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;

  const value = Number(raw);
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new Error(
      `${name} must be a number between ${min} and ${max}, got "${raw}"`,
    );
  }
  return value;
}

function readInteger(name, fallback, range) {
  const value = readNumber(name, fallback, range);
  if (!Number.isInteger(value))
    throw new Error(`${name} must be a whole number, got "${value}"`);
  return value;
}

function readUrl(name, fallback) {
  const raw = process.env[name] || fallback;
  if (!URL.canParse(raw))
    throw new Error(`${name} must be a valid URL, got "${raw}"`);
  return raw.replace(/\/+$/, "");
}

export const config = {
  port: readInteger("GATEWAY_PORT", 3000, { min: 1, max: 65535 }),
  model: {
    url: readUrl("MODEL_BACKEND_URL", "http://localhost:4000"),
    timeoutMs: readInteger("MODEL_TIMEOUT_MS", 5000, { min: 1, max: 300_000 }),
  },
  batching: {
    windowMs: readInteger("BATCH_WINDOW_MS", 50, { min: 0, max: 10_000 }),
    maxSize: readInteger("BATCH_MAX_SIZE", 16, { min: 1, max: 1000 }),
    maxInFlight: readInteger("BATCH_MAX_IN_FLIGHT", 1, { min: 1, max: 1000 }),
  },
  breaker: {
    failureThreshold: readInteger("BREAKER_FAILURE_THRESHOLD", 5, {
      min: 1,
      max: 1000,
    }),
    latencyThresholdMs: readInteger("BREAKER_LATENCY_THRESHOLD_MS", 2000, {
      min: 1,
      max: 300_000,
    }),
    cooldownMs: readInteger("BREAKER_COOLDOWN_MS", 10_000, {
      min: 0,
      max: 3_600_000,
    }),
    halfOpenPercent: readNumber("BREAKER_HALF_OPEN_PERCENT", 10, {
      min: 0.1,
      max: 100,
    }),
    successesToClose: readInteger("BREAKER_SUCCESSES_TO_CLOSE", 3, {
      min: 1,
      max: 1000,
    }),
  },
  metrics: {
    windowMs:
      readInteger("METRICS_WINDOW_SECONDS", 60, { min: 1, max: 3600 }) * 1000,
  },
  embeddingModel: process.env.EMBEDDING_MODEL || "Xenova/all-MiniLM-L6-v2",
  cache: {
    threshold: readNumber("CACHE_SIMILARITY_THRESHOLD", 0.85, {
      min: 0,
      max: 1,
    }),
    ttlMs:
      readInteger("CACHE_TTL_SECONDS", 3600, { min: 1, max: 31_536_000 }) *
      1000,
    maxStaleMs:
      readInteger("CACHE_MAX_STALE_SECONDS", 86_400, {
        min: 0,
        max: 31_536_000,
      }) * 1000,
    maxEntries: readInteger("CACHE_MAX_ENTRIES", 1000, {
      min: 0,
      max: 100_000,
    }),
  },
};
