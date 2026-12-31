const isObject = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value) => typeof value === "string" && value.trim() !== "";

const FAULT_LIMITS = { failureRate: 1, extraLatencyMs: 60_000 };

/** Returns a description of the problem, or null if the batch is valid. */
export function findBatchProblem(body, maxBatchSize) {
  const inputs = body?.inputs;
  if (!Array.isArray(inputs) || inputs.length === 0)
    return "inputs must be a non-empty array";
  if (inputs.length > maxBatchSize) {
    return `inputs has ${inputs.length} items, the maximum batch size is ${maxBatchSize}`;
  }
  if (
    !inputs.every(
      (input) => isObject(input) && isText(input.id) && isText(input.prompt),
    )
  ) {
    return "every input needs a non-empty string id and prompt";
  }
  if (new Set(inputs.map((input) => input.id)).size !== inputs.length)
    return "input ids must be unique";
  return null;
}

/** Returns a description of the problem, or null if the fault settings are valid. */
export function findFaultProblem(body) {
  if (!isObject(body) || Object.keys(body).length === 0) {
    return `send at least one of: ${Object.keys(FAULT_LIMITS).join(", ")}`;
  }
  for (const [name, value] of Object.entries(body)) {
    if (!Object.hasOwn(FAULT_LIMITS, name)) return `unknown setting "${name}"`;
    if (typeof value !== "number" || value < 0 || value > FAULT_LIMITS[name]) {
      return `${name} must be a number between 0 and ${FAULT_LIMITS[name]}`;
    }
  }
  return null;
}
