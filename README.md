# MINT – OTA Channel Manager & Revenue Management System

**MINT** is a commercial, multi-tenant SaaS platform designed for hotels, resorts, lodges, guest houses, and serviced apartments.

## Phase 1 Scope

Phase 1 delivers:
1. **OTA Channel Manager**: Centralized room inventory, rate plans, restrictions, real-time OTA synchronization, and reservation ingestion.
2. **Revenue Management Module**: Data-driven pricing recommendations, competitor rate analysis, and a strict human-in-the-loop **Pricing Approval Workflow** (unapproved rates are never published to OTAs).

> **Note**: Hotel PMS (front desk, check-in, check-out, housekeeping, hotel billing) is a completely separate **Phase 2** product. Phase 1 is engineered with clean API boundaries to support future PMS integration without rebuilding core services.

## Technology Stack

| Layer | Technology |
| :--- | :--- |
| **Frontend** | Next.js (App Router), TypeScript, Tailwind CSS, shadcn/ui |
| **Backend** | NestJS, TypeScript, REST API |
| **Database** | PostgreSQL with Prisma ORM |
| **Queue / Cache** | Redis & BullMQ |
| **Deployment** | Docker & Docker Compose |

## Brand Identity

- **Product Name**: MINT
- **Primary Colour**: Dark Green (`#0F3D2E` / `#14532D` palette)
- **Design**: Clean, modern, responsive SaaS dashboard for desktop and mobile.

## Repository Structure

```text
MINT-OTA-CHANNEL-MANAGER/
├── apps/
│   ├── web/                # Next.js frontend application
│   └── api/                # NestJS backend API & BullMQ workers
├── packages/
│   └── shared/             # Shared TypeScript types, DTOs, constants
├── infrastructure/
│   └── docker/             # Dockerfiles, Nginx/reverse-proxy & DB init scripts
├── docs/                   # Comprehensive architecture & specification docs
├── tests/                  # End-to-end & integration test suites
├── scripts/                # Operational, seeding, and maintenance scripts
├── AGENTS.md               # AI & developer coding, security & architecture rules
├── docker-compose.yml      # Local development infrastructure stack
├── .env.example            # Environment variable template (no real secrets)
└── README.md               # This file
```

## Documentation Index

All project specifications live in [`docs/`](./docs/):

1. [Project Overview](./docs/PROJECT_OVERVIEW.md)
2. [Software Requirements](./docs/SOFTWARE_REQUIREMENTS.md)
3. [System Architecture](./docs/SYSTEM_ARCHITECTURE.md)
4. [Database Schema](./docs/DATABASE_SCHEMA.md)
5. [API Documentation](./docs/API_DOCUMENTATION.md)
6. [OTA Integration Architecture](./docs/OTA_INTEGRATION_ARCHITECTURE.md)
7. [Inventory Engine](./docs/INVENTORY_ENGINE.md)
8. [Reservation Engine](./docs/RESERVATION_ENGINE.md)
9. [Revenue Management](./docs/REVENUE_MANAGEMENT.md)
10. [Pricing Approval Workflow](./docs/PRICING_APPROVAL_WORKFLOW.md)
11. [Security Requirements](./docs/SECURITY_REQUIREMENTS.md)
12. [Development Roadmap](./docs/DEVELOPMENT_ROADMAP.md)
13. [Testing Strategy](./docs/TESTING_STRATEGY.md)
14. [Deployment Guide](./docs/DEPLOYMENT_GUIDE.md)
15. [Future PMS Integration](./docs/FUTURE_PMS_INTEGRATION.md)
16. [Implementation Status](./docs/IMPLEMENTATION_STATUS.md)

## Getting Started

1. Copy `.env.example` to `.env` and configure local values.
2. Install dependencies:
   ```bash
   pnpm install
   ```
3. Start PostgreSQL 16 and Redis 7 (requires Docker Desktop):
   ```bash
   docker compose up -d postgres redis
   ```
4. Generate Prisma Client and run initial migrations:
   ```bash
   pnpm run db:generate
   pnpm run db:migrate
   ```
5. Start development servers (`web` on `:3000`, `api` on `:4000`, Swagger on `/api/docs`):
   ```bash
   pnpm run dev
   ```

Refer to [DEVELOPMENT_ROADMAP.md](./docs/DEVELOPMENT_ROADMAP.md) and [DEPLOYMENT_GUIDE.md](./docs/DEPLOYMENT_GUIDE.md) for full details.

