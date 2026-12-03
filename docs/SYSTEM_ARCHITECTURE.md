# MINT – System Architecture

## 1. High-Level Architecture

MINT follows a **modular monolith** backend architecture (NestJS) paired with a **Next.js** frontend and **Redis/BullMQ** asynchronous worker tier, backed by **PostgreSQL** via **Prisma**.

```text
+-------------------------------------------------------------------+
|                        Client Layer                               |
|   Next.js (App Router, TypeScript, Tailwind CSS, shadcn/ui)       |
|   - Hotel Dashboard (Desktop & Mobile)                            |
|   - Master Admin Console                                          |
+---------------------------------+---------------------------------+
                                  | HTTPS / REST (JWT + Refresh)
                                  v
+-------------------------------------------------------------------+
|                     API & Auth Gateway (NestJS)                   |
|   - Tenant Isolation Guard & RBAC Guard                           |
|   - Validation Pipes (DTOs) & Correlation ID Middleware           |
+---+--------------------+--------------------+---------------------+
    |                    |                    |
    v                    v                    v
+-----------+   +-----------------+   +-----------------------------+
| Core SaaS |   | Inventory &     |   | Revenue Management &        |
| Modules   |   | Reservation     |   | Pricing Approval Module     |
| - Tenants |   | Engines         |   | - Signal Aggregator         |
| - Props   |   | (Prisma Txns)   |   | - Recommendation Generator  |
| - Billing |   +--------+--------+   | - Approval Gate             |
+-----------+            |            +--------------+--------------+
                         |                           |
                         +-------------+-------------+
                                       | Enqueue Sync Jobs
                                       v
+-------------------------------------------------------------------+
|                  Async Processing (Redis + BullMQ)                |
|   - ota-inventory-sync   - ota-rate-sync   - ota-reservation-poll |
|   - revenue-calc         - notifications   - dlq-handler          |
+----------------------------------+--------------------------------+
                                   |
                                   v
+-------------------------------------------------------------------+
|                  OTA Connectivity Adapter Layer                   |
|   Common Interface: OtaChannelAdapter                             |
|   [Booking.com] [MakeMyTrip] [Goibibo] [Agoda] [Expedia] [Airbnb] |
+-------------------------------------------------------------------+
```

---

## 2. Component Responsibilities

### 2.1 Frontend (`apps/web`)
- Built with Next.js App Router, TypeScript, Tailwind CSS, and `shadcn/ui`.
- Communicates exclusively with `apps/api` over REST.
- Never stores OTA secrets, database credentials, or executes pricing/inventory mutations directly.

### 2.2 Backend API (`apps/api`)
- **HTTP API**: Modular NestJS modules (`auth`, `admin`, `tenants`, `properties`, `rooms`, `inventory`, `rates`, `reservations`, `ota`, `revenue`, `approvals`, `competitors`, `reports`, `notifications`, `audit`).
- **BullMQ Workers**: Can run in-process for small deployments or as dedicated worker containers (`MODE=worker`) for horizontal scaling.

### 2.3 Database (`PostgreSQL` + `Prisma`)
- Single source of truth for multi-tenant data, inventory matrices, rate calendars, reservations, recommendations, and audit logs.
- Uses database transactions (`$transaction`) with row-level locking (`SELECT ... FOR UPDATE`) for inventory and reservation mutations.

### 2.4 Cache & Queue (`Redis` + `BullMQ`)
- **Queues**: Separates time-critical inventory/rate pushes from slower revenue analytics and notification jobs.
- **Distributed Locks / Rate Limiting**: Protects outbound OTA API quotas per property/channel.

---

## 3. Data Flow Principles

1. **Inventory/Rate Change**: Manager updates inventory or approves a pricing recommendation -> API persists change in PostgreSQL transaction -> API enqueues `ota-sync` job in BullMQ -> Worker fans out to mapped OTA adapters -> SyncLog records outcome.
2. **Inbound Reservation**: OTA sends webhook (or poll worker fetches booking) -> Idempotency check (`otaChannel + externalBookingId + eventVersion`) -> Transactional reservation upsert + inventory deduction -> Notification + outbound inventory sync to *other* OTAs to prevent oversell.

