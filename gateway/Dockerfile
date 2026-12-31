# Not alpine: the embedding runtime (onnxruntime) needs glibc.
FROM node:24-slim
ENV NODE_ENV=production
WORKDIR /app

# Embeddings run on the CPU in Node, so skip the GPU files and remove the
# browser runtime, the binaries for other systems and npm's download cache.
COPY package.json package-lock.json ./
RUN ONNXRUNTIME_NODE_INSTALL=skip npm ci \
  && rm -rf node_modules/onnxruntime-web \
    node_modules/onnxruntime-node/bin/*/darwin \
    node_modules/onnxruntime-node/bin/*/win32 \
    /root/.npm

# The model becomes part of the image, so the gateway starts without internet access.
ARG EMBEDDING_MODEL=Xenova/all-MiniLM-L6-v2
ENV EMBEDDING_MODEL=$EMBEDDING_MODEL
COPY scripts/download-model.js ./scripts/
COPY src/embedder.js ./src/
RUN node scripts/download-model.js && chown -R node:node .cache

COPY src ./src

USER node
CMD ["node", "src/server.js"]
