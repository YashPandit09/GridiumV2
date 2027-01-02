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

# One hosted writer. Only the Node gateway is public. Compose targets the earlier
# stages explicitly and keeps its isolated local profile.
FROM engine AS demo
USER root
RUN apt-get update && apt-get install -y --no-install-recommends libstdc++6 gosu \
    && rm -rf /var/lib/apt/lists/*
COPY --from=gateway /usr/local/bin/node /usr/local/bin/node
COPY --from=gateway /app/backend backend
COPY --from=gateway /app/frontend/dist frontend/dist
COPY app.py .
ENV GRIDIUM_HOSTED_DEMO=1 PYTHONDONTWRITEBYTECODE=1
CMD ["sh", "-ec", "chown lab:lab /data && exec gosu lab python app.py --prod"]
