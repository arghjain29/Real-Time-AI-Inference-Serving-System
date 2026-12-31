import { fileURLToPath } from "node:url";
import { env, pipeline } from "@huggingface/transformers";

env.cacheDir = fileURLToPath(new URL("../.cache", import.meta.url));

const MAX_TOKENS = 256;

/** Turns text into vectors whose dot product says how similar two texts are. */
export class Embedder {
  constructor(extractor) {
    this.extractor = extractor;
  }

  static async load(modelName) {
    return new Embedder(
      await pipeline("feature-extraction", modelName, { dtype: "q8" }),
    );
  }

  /**
   * Returns null when the model can't see the whole text: it cuts long texts, and it
   * reads every unknown symbol (such as an emoji) as the same token.
   */
  async embed(text) {
    const { tokenizer } = this.extractor;
    const tokens = tokenizer.encode(text);
    if (tokens.length > MAX_TOKENS || tokens.includes(tokenizer.unk_token_id))
      return null;

    const { data } = await this.extractor(text, {
      pooling: "mean",
      normalize: true,
    });
    return data;
  }
}
