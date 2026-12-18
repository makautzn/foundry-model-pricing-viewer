FROM node:22-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY tsconfig.json vite.config.ts index.html ./
COPY src ./src
RUN npx vite build

FROM node:22-slim
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8080 \
    CACHE_DIR=/app/cache \
    MIN_REFRESH_MS=900000
WORKDIR /app
# The server only uses Node built-ins, so no node_modules are needed at runtime.
COPY package.json ./
COPY server ./server
COPY --from=build /app/dist ./dist
COPY --from=build /app/src/data/options.json ./src/data/options.json
RUN mkdir -p /app/cache && chown -R node:node /app/cache
USER node
EXPOSE 8080
CMD ["node", "server/server.mjs"]
