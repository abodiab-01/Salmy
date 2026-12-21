FROM node:22-slim AS builder

WORKDIR /app

# Install dependencies (works with or without package-lock.json)
COPY package.json ./
RUN npm install --include=dev --no-audit --no-fund

# Copy project source and build frontend + server bundle
COPY . .
RUN npm run build && \
    npx esbuild server.ts \
      --bundle \
      --platform=node \
      --format=esm \
      --packages=external \
      --outfile=server.js

FROM node:22-slim AS runner

WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3000

COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund

COPY --from=builder /app/dist ./dist
COPY --from=builder /app/server.js ./server.js

USER node

EXPOSE 3000

CMD ["node", "server.js"]
