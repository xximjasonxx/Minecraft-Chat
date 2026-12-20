FROM node:26.15.1-bookworm-slim@sha256:91800df00693b328158b9ed5ed77eb28d63afdba500fed37789eed57dc17e214

WORKDIR /app
ENV NODE_ENV=production APP_MODE=azure PORT=4174
COPY package.json ./
COPY server/ ./server/
COPY dist/ ./dist/

USER node
EXPOSE 4174
CMD ["node", "server/index.ts"]
