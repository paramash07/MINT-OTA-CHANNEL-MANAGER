# MINT – Software Requirements Specification (SRS)

## 1. Scope & Boundaries

This specification covers **MINT Phase 1**: the **OTA Channel Manager** and **Revenue Management System**.
Out of scope for Phase 1: front desk operations, check-in/check-out, housekeeping, POS, and guest folio billing (reserved for Phase 2 PMS).

---

## 2. Functional Requirements (19 Core Modules)

### 2.1 Platform & Tenant Administration
1. **Mint Master Admin**: Platform-wide console to manage tenants, approve/suspend hotel accounts, monitor global OTA sync health, manage subscription plans, and view platform audit logs.
2. **Hotel Registration**: Self-service or admin-assisted onboarding flow collecting organization details, primary property info, timezone, currency, and admin user credentials.
3. **Multi-Tenant Management**: Strict logical isolation per tenant organization (`tenantId`) across database queries, API routes, background jobs, and cached keys.
4. **Multi-Property Management**: A single tenant may manage multiple properties (e.g., resorts, city hotels), each with its own timezone, currency, room types, rate plans, and OTA connections.
5. **Subscription Management**: Plan tiers (e.g., Starter, Growth, Enterprise), property/room limits, trial/active/past-due/suspended states, and feature gating.

### 2.2 Inventory, Rates & Channel Distribution
6. **Room Type Management**: Define room categories (e.g., Deluxe King, Ocean Suite), physical room counts (total sellable inventory), base occupancy, max adults/children, and amenities metadata.
7. **Centralized Inventory**: Date-based availability matrix per property/room type with bulk date-range updates, stop-sell toggles, and transactional deduction/restoration on reservations.
8. **OTA Account Management**: Connect and configure authorized credentials/connection IDs per property for Booking.com, MakeMyTrip, Goibibo, Agoda, Expedia, and Airbnb, with connection health checks.
9. **OTA Room Mapping**: Map internal MINT room types to external OTA room IDs (1:1 or 1:N) with validation.
10. **Rate Plan Mapping**: Map internal MINT rate plans (e.g., BAR, Non-Refundable, Breakfast Included) to external OTA rate plan IDs, including derived rate rules (e.g., `-10%` of BAR) and tax/meal-plan flags.
11. **Rate Management**: Date-based rate calendar per room type & rate plan, supporting base rates, occupancy-based pricing, min/max stay, CTA (Closed to Arrival), CTD (Closed to Departure), and bulk updates.

### 2.3 Reservations & Sync Observability
12. **Reservation Synchronization**: Idempotent ingestion of new bookings, modifications, and cancellations from OTAs via webhooks or scheduled polling, updating centralized inventory atomically.
13. **Synchronization Logs**: Searchable, filterable audit trail of every outbound inventory/rate push and inbound reservation event, showing payload status, latency, retries, and error codes.
14. **Notifications**: In-app and email alerts for new/cancelled reservations, OTA sync failures, low inventory warnings, and pending pricing recommendations.

### 2.4 Revenue Management & Pricing Approval
15. **Pricing Recommendation Engine**: Generates daily/date-range price recommendations per room type using occupancy, booking pickup velocity, demand signals, seasonality, historical performance, and competitor rates, along with human-readable reasons.
16. **Hotel Manager Pricing Approval**: Dedicated workflow where managers view recommendations, inspect reasons, edit recommended prices, approve individually or in bulk, reject with optional reason, and inspect full approval history. **Unapproved rates are never pushed to OTAs.**
17. **Competitor Rate Analysis**: Tracks configured competitor properties' public/licensed rate benchmarks across dates and room categories to inform pricing decisions.
18. **Revenue Reporting**: Dashboards and exports for Total Revenue, ADR (Average Daily Rate), RevPAR (Revenue Per Available Room), occupancy %, channel mix, pickup pace, and approval impact.

### 2.5 Access Control
19. **User and Role Management**: Tenant-scoped user invitations, role assignments (`TenantOwner`, `PropertyManager`, `RevenueManager`, `OperationsStaff`, `Viewer`), and property-level access scoping.

---

## 3. Non-Functional Requirements

- **Performance**: API p95 response time < 300ms for dashboard reads; inventory/rate push queued within < 1s of mutation.
- **Reliability**: At-least-once background job delivery via BullMQ with exponential backoff and dead-letter queues; zero double-deduction on duplicate OTA webhooks.
- **Security**: AES-256-GCM encryption for OTA credentials, strict RBAC, JWT + HTTP-only refresh tokens, full audit trail.
- **Availability & Scalability**: Stateless NestJS API and worker processes horizontally scalable behind a load balancer.
- **Usability**: Responsive desktop & mobile UI using MINT dark green theme.

