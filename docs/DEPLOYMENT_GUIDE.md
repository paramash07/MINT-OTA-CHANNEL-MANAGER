# MINT – Deployment Guide

## 1. Prerequisites

- **Node.js**: `>= 20.0.0` (verified on `v24.20.0`)
- **pnpm**: `>= 9.0.0` (verified on `12.25.1`)
- **Docker Desktop** (for local PostgreSQL 16 and Redis 7)

---

## 2. Local Development Setup

1. Copy `.env.example` to `.env` and set local credentials:
   ```powershell
   Copy-Item .env.example .env
   ```
2. Install workspace dependencies:
   ```powershell
   pnpm install
   ```
3. Start PostgreSQL 16 and Redis 7 via Docker Compose:
   ```powershell
   docker compose up -d postgres redis
   docker compose ps
   ```
4. Generate Prisma Client and run initial database migration:
   ```powershell
   pnpm run db:generate
   pnpm run db:migrate -- --name init_foundation
   ```
5. Start the API and Web frontend in development mode:
   ```powershell
   pnpm run dev
   ```
   - **Frontend**: `http://localhost:3000`
   - **Backend API**: `http://localhost:4000/api/v1`
   - **Swagger Docs**: `http://localhost:4000/api/docs`
   - **Health Check**: `http://localhost:4000/api/v1/health`

---

## 3. Production Architecture Recommendations

- **Web (`apps/web`)**: Multi-stage Node.js/Next.js container behind a TLS-terminating reverse proxy (Nginx / Caddy / Cloud Load Balancer).
- **API (`apps/api` HTTP mode)**: Horizontally scaled stateless NestJS containers.
- **Worker (`apps/api` Worker mode)**: Dedicated NestJS + BullMQ worker containers so heavy OTA sync bursts or revenue calculations do not impact API latency.
- **Database**: Managed PostgreSQL 16+ with automated daily backups, point-in-time recovery (PITR), and connection pooling (PgBouncer).
- **Queue/Cache**: Managed Redis 7+ with AOF persistence enabled (`appendonly yes`) so queued OTA sync jobs survive restarts.
- **Secrets**: Inject `DATABASE_URL`, `JWT_*`, and `ENCRYPTION_MASTER_KEY` via cloud secret manager—never bake secrets into Docker images.
