import { Embedder } from "../src/embedder.js";

/** Downloads the embedding model into the cache folder. Used while building the Docker image. */
await Embedder.load(process.env.EMBEDDING_MODEL);
