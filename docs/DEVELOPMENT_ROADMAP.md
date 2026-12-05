# MINT – Development Roadmap

Development is structured into **12 sequential phases** from architecture through production deployment.

| Phase | Name | Key Deliverables |
| :--- | :--- | :--- |
| **1** | **Architecture and Planning** | Repository structure, 15 specification docs, `AGENTS.md`, `docker-compose.yml`, `.env.example` |
| **2** | **Project Foundation** | Monorepo workspace (`apps/web`, `apps/api`, `packages/shared`), NestJS + Prisma + BullMQ setup, Next.js + Tailwind + `shadcn/ui` with MINT dark green theme |
| **3** | **Authentication and Multi-Tenancy** | JWT + HTTP-only refresh auth, RBAC guards, `TenantContextGuard`, User/Role management, Mint Master Admin console |
| **4** | **Hotel and Property Management** | Hotel registration flow, multi-property CRUD, timezone/currency config, subscription plans & limits |
| **5** | **Room and Inventory Management** | Room type CRUD, centralized `inventory_days` calendar, bulk updates, transactional locking |
| **6** | **Rate Management** | Base & derived `rate_plans`, `rate_days` calendar, restrictions (min/max stay, CTA, CTD), bulk rate editor |
| **7** | **Reservation Engine** | Canonical reservation models, idempotent webhook/poll ingestion, atomic inventory deduction/restoration, notifications |
| **8** | **OTA Integration Framework** | `OtaChannelAdapter` interface, encrypted credentials, room/rate mapping UI, adapters for Booking.com, MakeMyTrip, Goibibo, Agoda, Expedia, Airbnb, sync logs |
| **9** | **Revenue Management** | Occupancy/pickup/seasonality/historical signal aggregator, competitor rate analysis, `PricingRecommendation` generator |
| **10** | **Pricing Approval** | Approval queue UI, reason inspection, inline rate editing, single & bulk approve/reject, immutable approval history, gated OTA rate push |
| **11** | **Reporting** | Revenue, ADR, RevPAR, occupancy %, channel mix, pickup pace, and approval impact dashboards + CSV export |
| **12** | **Testing and Deployment** | Full unit/integration/E2E test suite, load/concurrency testing, production Dockerfiles, CI/CD, monitoring |

## Phase 8 Subphases

Phase 8 is delivered in subphases. They are not additional top-level phases; the roadmap remains 12 phases.

| Subphase | Name | Status |
| :--- | :--- | :--- |
| 8A | OTA database and architecture foundation | Completed |
| 8B | Secure OTA account and credentials foundation | Completed |
| 8C.1–8C.3 | Property, room and rate-plan mapping APIs | Completed |
| 8D | OTA channel management and mapping UI | Completed |
| 8E | OTA provider adapter framework | Completed — framework only: adapter contract, registry, `NOT_IMPLEMENTED` placeholders for all six OTAs, normalized types, error/retry policy, credential boundary, guarded transport (no network), mapping resolver, sync recorder. The pricing approval check only validates caller-supplied intent (no stored approval record). No live provider integration |
| 8F (proposed) | BullMQ outbound sync queues and workers | Not started — must first meet the mandatory requirements in `OTA_INTEGRATION_ARCHITECTURE.md` §11 (stored pricing-approval verification, trusted tenant scope, `nextAttemptAt` on claim, lease-based recovery of stuck jobs, attempt-limit validation, no sandbox adapters on production accounts) |
| 8G (proposed) | Webhook receivers and reservation ingestion | Not started |
| 8H (proposed) | Connection testing, sync-log and health APIs/UI | Not started |
| Later | Real provider or connectivity-partner adapters | Requires authorized provider specifications and sandbox access |

