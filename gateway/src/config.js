function readInteger(name, fallback, { min, max }) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;

  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}, got "${raw}"`);
  }
  return value;
}

function readUrl(name, fallback) {
  const raw = process.env[name] || fallback;
  if (!URL.canParse(raw)) throw new Error(`${name} must be a valid URL, got "${raw}"`);
  return raw.replace(/\/+$/, '');
}

export const config = {
  port: readInteger('GATEWAY_PORT', 3000, { min: 1, max: 65535 }),
  model: {
    url: readUrl('MODEL_BACKEND_URL', 'http://localhost:4000'),
    timeoutMs: readInteger('MODEL_TIMEOUT_MS', 10_000, { min: 1, max: 300_000 }),
  },
  batching: {
    windowMs: readInteger('BATCH_WINDOW_MS', 50, { min: 0, max: 10_000 }),
    maxSize: readInteger('BATCH_MAX_SIZE', 16, { min: 1, max: 1000 }),
    maxInFlight: readInteger('BATCH_MAX_IN_FLIGHT', 1, { min: 1, max: 1000 }),
  },
};
