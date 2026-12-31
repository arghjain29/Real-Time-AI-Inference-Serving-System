import { createApp } from "./app.js";
import { config } from "./config.js";
import { StubModel } from "./stub-model.js";

const model = new StubModel(config.model, config.faults);

const server = createApp({ model }).listen(config.port, (error) => {
  if (error) throw error;
  console.log(`model-backend listening on port ${config.port}`);
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
