# npm run build:image supplies the exact version from .nvmrc.
ARG NODE_VERSION
FROM node:${NODE_VERSION:?required}-trixie-slim

WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json .nvmrc ./
COPY src/check-node-version.ts src/
RUN --mount=type=cache,target=/root/.npm npm ci --omit=dev

COPY src/ src/
USER node
EXPOSE 3000
CMD ["node", "src/server.ts"]
