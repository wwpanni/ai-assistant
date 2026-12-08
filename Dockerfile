FROM node:22-bookworm-slim
WORKDIR /app
COPY package.json ./
COPY server ./server
COPY web ./web
# Normalize modes inherited from NAS uploads or Windows ZIP extraction.
RUN find /app -type d -exec chmod 755 {} + \
    && find /app -type f -exec chmod 644 {} + \
    && mkdir -p /data && chown node:node /data && chmod 700 /data
USER node
RUN node --check /app/server/main.mjs \
    && node --check /app/server/auth.mjs \
    && node -e "const fs=require('node:fs'); for(const p of ['/app/server/main.mjs','/app/web/index.html','/app/web/app.js','/app/web/styles.css']) fs.accessSync(p,fs.constants.R_OK)"
ENV DATA_DIR=/data PORT=5080
EXPOSE 5080
CMD ["node", "server/main.mjs"]
