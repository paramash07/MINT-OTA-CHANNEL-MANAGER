# MINT – Deployment Guide

## 1. Local Development Setup (Docker Infrastructure)

1. Copy `.env.example` to `.env` and set strong local passwords/secrets.
2. Start PostgreSQL and Redis:
   ```bash
   docker compose up -d postgres redis
   ```
3. Verify services are healthy:
   ```bash
   docker compose ps
   ```
*(Application containers for `api`, `worker`, and `web` will be added to `infrastructure/docker/` and `docker-compose.yml` during Phase 2: Project Foundation.)*

---

## 2. Production Architecture Recommendations

- **Web (`apps/web`)**: Multi-stage Node.js/Next.js container behind a TLS-terminating reverse proxy (Nginx / Caddy / Cloud Load Balancer).
- **API (`apps/api` HTTP mode)**: Horizontally scaled stateless NestJS containers.
- **Worker (`apps/api` Worker mode)**: Dedicated NestJS + BullMQ worker containers so heavy OTA sync bursts or revenue calculations do not impact API latency.
- **Database**: Managed PostgreSQL 16+ with automated daily backups, point-in-time recovery (PITR), and connection pooling (PgBouncer).
- **Queue/Cache**: Managed Redis 7+ with AOF persistence enabled (`appendonly yes`) so queued OTA sync jobs survive restarts.
- **Secrets**: Inject `DATABASE_URL`, `JWT_*`, and `ENCRYPTION_MASTER_KEY` via cloud secret manager (AWS Secrets Manager, GCP Secret Manager, or Vault)—never bake secrets into Docker images.

