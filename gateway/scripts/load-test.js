/**
 * Compares gateways under concurrent load and prints a Markdown table.
 * Usage: node scripts/load-test.js "without batching=http://localhost:3001" ...
 *
 * Each simulated user sends its next request as soon as the last one is answered.
 */
import { percentiles } from "../src/metrics.js";

const USER_COUNTS = (process.env.USER_COUNTS || "1,8,32,64")
  .split(",")
  .map(Number);
const DURATION_MS = Number(process.env.DURATION_SECONDS || 10) * 1000;

const targets = process.argv.slice(2).map((argument) => {
  const [name, url] = argument.split("=");
  return { name, url };
});
if (targets.length === 0 || targets.some(({ url }) => !URL.canParse(url))) {
  console.error('Usage: node scripts/load-test.js "name=http://host:port" ...');
  process.exit(1);
}

let promptCount = 0;

/** Sends one request and checks that the answer belongs to its own prompt. */
async function sendRequest(url) {
  promptCount += 1;
  const prompt = `Load test prompt ${promptCount}`;
  const startedAt = performance.now();
  try {
    const res = await fetch(`${url}/infer`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prompt }),
    });
    const { output } = await res.json();
    const latencyMs = performance.now() - startedAt;
    if (!res.ok) return { result: "failed", latencyMs };
    const isOwnAnswer = output.endsWith(`: ${prompt}`);
    return { result: isOwnAnswer ? "ok" : "mixed up", latencyMs };
  } catch {
    return { result: "failed", latencyMs: performance.now() - startedAt };
  }
}

async function countModelCalls(url) {
  const res = await fetch(`${url}/metrics`);
  const { sizes } = (await res.json()).sinceStart.batches;
  let calls = 0;
  let inputs = 0;
  for (const [size, count] of Object.entries(sizes)) {
    calls += count;
    inputs += size * count;
  }
  return { calls, inputs };
}

/** Measures for `DURATION_MS`, starting once every user has had a first answer. */
async function runLoad({ url }, userCount) {
  const before = await countModelCalls(url);
  const responses = [];
  let usersWarmedUp = 0;
  let measureFrom = Infinity;
  const isOver = () => performance.now() >= measureFrom + DURATION_MS;

  async function simulateUser() {
    await sendRequest(url);
    usersWarmedUp += 1;
    if (usersWarmedUp === userCount) measureFrom = performance.now();

    while (!isOver()) {
      const response = await sendRequest(url);
      if (performance.now() >= measureFrom && !isOver())
        responses.push(response);
    }
  }
  await Promise.all(Array.from({ length: userCount }, simulateUser));

  const after = await countModelCalls(url);
  const countOf = (result) =>
    responses.filter((response) => response.result === result).length;
  const succeeded = responses.filter(({ result }) => result === "ok");
  return {
    requestsPerSecond: succeeded.length / (DURATION_MS / 1000),
    ...percentiles(succeeded.map(({ latencyMs }) => latencyMs)),
    averageBatch: (after.inputs - before.inputs) / (after.calls - before.calls),
    failed: countOf("failed"),
    mixedUp: countOf("mixed up"),
  };
}

const printRow = (cells) => console.log(`| ${cells.join(" | ")} |`);

const header = [
  "Users",
  "Gateway",
  "Requests/s",
  "p50 ms",
  "p95 ms",
  "p99 ms",
  "Avg batch",
  "Failed",
  "Mixed up",
];
printRow(header);
printRow(header.map(() => "---"));

for (const userCount of USER_COUNTS) {
  for (const target of targets) {
    const result = await runLoad(target, userCount);
    printRow([
      userCount,
      target.name,
      result.requestsPerSecond.toFixed(1),
      ...[result.p50, result.p95, result.p99].map((ms) => ms?.toFixed(0)),
      result.averageBatch.toFixed(1),
      result.failed,
      result.mixedUp,
    ]);
  }
}
