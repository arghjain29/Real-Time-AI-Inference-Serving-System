function readPort(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;

  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`${name} must be a port between 1 and 65535, got "${raw}"`);
  }
  return port;
}

export const config = {
  port: readPort('MODEL_BACKEND_PORT', 4000),
};
