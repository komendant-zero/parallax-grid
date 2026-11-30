FROM node:22-alpine

WORKDIR /app

ENV NODE_ENV=production \
    PORT=7777 \
    HOST=0.0.0.0 \
    DATA_DIR=/app/data

# No runtime dependencies: copy the app directly.
COPY --chown=node:node package.json ./
COPY --chown=node:node server ./server
COPY --chown=node:node web ./web
COPY --chown=node:node mcp ./mcp
COPY --chown=node:node mcp.servers.json ./

RUN mkdir -p /app/data && chown -R node:node /app/data

USER node

EXPOSE 7777

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||7777)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server/index.js"]
