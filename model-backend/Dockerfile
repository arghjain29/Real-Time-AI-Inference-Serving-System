FROM node:24-slim
ENV NODE_ENV=production
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci && rm -rf /root/.npm

COPY src ./src

USER node
CMD ["node", "src/server.js"]
