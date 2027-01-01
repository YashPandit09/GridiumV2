# Local synthetic lab. Build with `docker compose build`; see docs/release.md.
FROM python:3.12-slim-bookworm AS engine
WORKDIR /app
COPY requirements-lab.txt .
RUN pip install --no-cache-dir --only-binary=:all: --require-hashes -r requirements-lab.txt
COPY ai-engine ai-engine
COPY fixtures fixtures
COPY schemas schemas
COPY shared shared
RUN useradd --create-home lab && mkdir /data && chown lab /data
USER lab
CMD ["python", "ai-engine/main.py"]

FROM node:22.14.0-bookworm-slim AS web
WORKDIR /app
COPY frontend/package.json frontend/package-lock.json frontend/
RUN npm ci --prefix frontend
COPY frontend frontend
COPY fixtures fixtures
COPY schemas schemas
COPY shared shared
COPY experiments experiments
RUN npm run build --prefix frontend

FROM node:22.14.0-bookworm-slim AS gateway
WORKDIR /app
COPY backend/package.json backend/package-lock.json backend/
RUN npm ci --prefix backend --omit=dev
COPY backend backend
COPY fixtures fixtures
COPY schemas schemas
COPY shared shared
COPY --from=web /app/frontend/dist frontend/dist
USER node
CMD ["node", "backend/index.js"]
