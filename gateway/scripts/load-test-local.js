/**
 * Runs the load test without Docker: starts the model backend and two gateways
 * on spare ports, compares them and stops them again.
 * The settings match docker-compose.load-test.yml.
 */
import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";

const gatewayDir = fileURLToPath(new URL("..", import.meta.url));
const modelDir = fileURLToPath(new URL("../../model-backend", import.meta.url));

const MODEL_PORT = 4100;
const UNBATCHED_PORT = 3101;
const BATCHED_PORT = 3102;

const gatewaySettings = {
  MODEL_BACKEND_URL: `http://localhost:${MODEL_PORT}`,
  CACHE_MAX_ENTRIES: 0,
  MODEL_TIMEOUT_MS: 60_000,
  BREAKER_LATENCY_THRESHOLD_MS: 60_000,
};

const servers = [];

/** Starts a server and resolves once it logs that it is listening. */
function startServer(cwd, settings) {
  return new Promise((resolve, reject) => {
    const server = spawn(process.execPath, ["src/server.js"], {
      cwd,
      env: { ...process.env, ...settings },
      stdio: ["ignore", "pipe", "inherit"],
    });
    servers.push(server);
    server.stdout.on("data", (chunk) => {
      if (chunk.includes("listening")) resolve();
    });
    server.once("error", reject);
    server.once("exit", () => reject(new Error(`Server in ${cwd} stopped`)));
  });
}

try {
  console.log("Starting the model backend and two gateways...");
  await Promise.all([
    startServer(modelDir, { MODEL_BACKEND_PORT: MODEL_PORT }),
    startServer(gatewayDir, {
      ...gatewaySettings,
      GATEWAY_PORT: UNBATCHED_PORT,
      BATCH_MAX_SIZE: 1,
    }),
    startServer(gatewayDir, { ...gatewaySettings, GATEWAY_PORT: BATCHED_PORT }),
  ]);

  const loadTest = spawn(
    process.execPath,
    [
      "scripts/load-test.js",
      `without batching=http://localhost:${UNBATCHED_PORT}`,
      `with batching=http://localhost:${BATCHED_PORT}`,
    ],
    { cwd: gatewayDir, stdio: "inherit" },
  );
  [process.exitCode] = await once(loadTest, "exit");
} finally {
  for (const server of servers) server.kill();
}
