# Built from the root of the repository: the types of the client come from the contract of the core.
FROM node:24-slim AS web

WORKDIR /repo/web
COPY web/package.json web/package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY core/openapi.json /repo/core/openapi.json
COPY web ./

# The browsers of the image are the ones of this exact version of Playwright, the same as in package.json.
FROM mcr.microsoft.com/playwright:v1.64.1-noble AS e2e

WORKDIR /repo/web
COPY --from=web /repo/web ./
