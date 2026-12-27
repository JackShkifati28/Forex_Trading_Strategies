# Builds the web app and runs it together with the server. Build from this folder: docker build -t forex-app .
FROM node:22-slim AS web
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN EXPO_OFFLINE=1 EXPO_NO_TELEMETRY=1 npm run build

FROM node:22-slim
WORKDIR /app
COPY server/package.json server/package-lock.json server/
RUN npm ci --omit=dev --prefix server
COPY server server
COPY shared shared
COPY --from=web /app/dist dist
COPY package.json ./
ENV NODE_ENV=production DB_FILE=/data/app.db PORT=8080 PROXIED=1
RUN mkdir /data && chown node /data
VOLUME /data
USER node
EXPOSE 8080
WORKDIR /app/server
CMD ["node", "main.ts"]
