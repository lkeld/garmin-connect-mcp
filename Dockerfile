# Remote Garmin Connect MCP server (single user). See docs/SELF_HOSTING.md.
FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
COPY scripts ./scripts
RUN npm run build && npm prune --omit=dev

FROM node:24-bookworm-slim
ENV NODE_ENV=production \
    GARMIN_MCP_HOME=/data \
    GARMIN_MCP_SECRET_STORE=file \
    GARMIN_MCP_DOCKER=1 \
    HOST=0.0.0.0 \
    PORT=8765
WORKDIR /app
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --from=build --chown=node:node /app/package.json ./package.json
RUN chmod +x /app/dist/src/bin.js && ln -s /app/dist/src/bin.js /usr/local/bin/garmin-connect-mcp \
    && mkdir -p /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 8765
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8765/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/src/bin.js", "serve", "--http"]
