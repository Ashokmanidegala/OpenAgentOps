# OpenAgentOps application image (CI/CD builds and pushes this to Docker Hub).
FROM node:24-alpine

WORKDIR /app

# Install dependencies first for better layer caching.
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

# Copy source, config and assets (see .dockerignore for exclusions).
COPY . .

# Build React frontend + Mastra server bundle.
RUN npm run build

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=4111
EXPOSE 4111

# Mastra CLI builds the standalone server at .mastra/output/index.mjs.
CMD ["node", ".mastra/output/index.mjs"]
