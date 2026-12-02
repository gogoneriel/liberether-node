# LiberEther node agent. Node 22 slim; no build step, plain ESM.
FROM node:22-slim

WORKDIR /app

COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund

COPY src ./src

CMD ["node", "src/agent.mjs"]
