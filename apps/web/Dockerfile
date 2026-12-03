FROM node:26.13.1-trixie AS build

WORKDIR /app

COPY . .

# Build shared code before the web app because the web app imports it.
RUN node_version="$(cat .node-version)" \
  && test "$(node --version)" = "v${node_version}" \
  && pnpm_version="$(node -p "require('./package.json').packageManager.split('@')[1]")" \
  && curl -fsSL https://get.pnpm.io/install.sh | PNPM_VERSION="${pnpm_version}" sh - \
  && ln -s /root/.local/share/pnpm/bin/pnpm /usr/local/bin/pnpm \
  && CI=1 pnpm install --frozen-lockfile

ARG VITE_SITE_URL
ARG VITE_API_URL
ARG VITE_SENTRY_DSN
ARG VITE_SENTRY_ENVIRONMENT
ARG VITE_SENTRY_SECURITY_ENDPOINT

ENV VITE_API_URL=${VITE_API_URL}

RUN pnpm --filter @slate/shared build \
  && pnpm --filter @slate/web build \
  && node --input-type=module -e ' \
    import { readFileSync, writeFileSync } from "node:fs"; \
    const apiUrl = new URL(process.env.VITE_API_URL); \
    if (!["http:", "https:"].includes(apiUrl.protocol)) throw new Error("VITE_API_URL must use HTTP or HTTPS"); \
    const template = readFileSync("apps/web/nginx.conf", "utf8"); \
    writeFileSync("/app/nginx.conf", template.replaceAll("__API_ORIGIN__", apiUrl.origin)); \
  '

FROM nginx:trixie

COPY --from=build /app/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/apps/web/dist/client/ /usr/share/nginx/html/

EXPOSE 80
