import express from "express";
import { ModelFailure } from "./stub-model.js";
import { findBatchProblem, findFaultProblem } from "./validation.js";

const sendError = (res, status, code, message) =>
  res.status(status).json({ error: { code, message } });

export function createApp({ model }) {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "1mb" }));

  app.get("/health", (req, res) => {
    res.json({ status: "ok", service: "model-backend" });
  });

  app.post("/predict", async (req, res) => {
    const problem = findBatchProblem(req.body, model.maxBatchSize);
    if (problem) return sendError(res, 400, "INVALID_REQUEST", problem);

    // If the caller gives up, don't spend model time on its queued batch.
    const caller = new AbortController();
    res.on("close", () => caller.abort());

    try {
      res.json(await model.predict(req.body.inputs, { signal: caller.signal }));
    } catch (error) {
      if (caller.signal.aborted) return;
      if (!(error instanceof ModelFailure)) throw error;
      sendError(res, 500, "MODEL_FAILURE", error.message);
    }
  });

  // Lets demos and tests break the model on purpose, without a restart.
  app.get("/admin/faults", (req, res) => {
    res.json(model.faults);
  });

  app.patch("/admin/faults", (req, res) => {
    const problem = findFaultProblem(req.body);
    if (problem) return sendError(res, 400, "INVALID_REQUEST", problem);
    res.json(model.setFaults(req.body));
  });

  app.use((req, res) => {
    sendError(res, 404, "NOT_FOUND", `No route for ${req.method} ${req.path}`);
  });

  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    if (error.status >= 400 && error.status < 500) {
      return sendError(res, error.status, "INVALID_REQUEST", error.message);
    }
    console.error(error);
    sendError(res, 500, "INTERNAL_ERROR", "Unexpected error");
  });

  return app;
}
