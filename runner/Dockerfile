FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends python3 git ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY main.mjs ./main.mjs
RUN chmod 755 /app && chmod 644 /app/main.mjs \
    && mkdir -p /workspace && chown node:node /workspace && chmod 700 /workspace
USER node
RUN node --check /app/main.mjs
WORKDIR /workspace
CMD ["node", "/app/main.mjs"]
