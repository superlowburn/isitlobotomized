FROM oven/bun:1-slim

WORKDIR /app
COPY package.json tsconfig.json ./
COPY assets ./assets
COPY public ./public
COPY src ./src
COPY bin ./bin

ENV PORT=3456
ENV SITE_DOMAIN=modelpulse.automadic.ai

EXPOSE 3456
CMD ["bun", "src/server.ts"]
