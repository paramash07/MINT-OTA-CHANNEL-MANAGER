# MINT – Project Overview

## 1. Executive Summary

**MINT** is a commercial, multi-tenant SaaS **OTA Channel Manager & Revenue Management System** built for hotels, resorts, lodges, guest houses, and serviced apartments. MINT enables hospitality operators to distribute room inventory and rates across major Online Travel Agencies (OTAs) from a single centralized dashboard while optimizing room pricing through data-driven revenue recommendations and a mandatory human-in-the-loop approval workflow.

---

## 2. Product Vision & Phasing

### Phase 1 (Current Scope): OTA Channel Manager & Revenue Management
Phase 1 focuses exclusively on distribution and revenue optimization:
- **Centralized Inventory & Rate Distribution**: Real-time synchronization of room availability, rates, and restrictions (stop-sell, min/max stay, CTA/CTD) across connected OTAs.
- **Unified Reservation Ingestion**: Automatic, idempotent ingestion of bookings, modifications, and cancellations from OTAs with transactional inventory updates.
- **Revenue Management & Pricing Approval**: Automated pricing recommendations powered by occupancy, booking pickup, demand, seasonality, historical performance, and competitor rates—paired with a strict manager approval gate before any rate is published.
- **Multi-Tenant SaaS Operations**: Master Admin portal, hotel onboarding, multi-property management, RBAC, audit logging, and subscription tracking.

### Phase 2 (Future Separate Product): Hotel PMS
Front desk operations, guest check-in/check-out, housekeeping, and guest folio billing will be built as a separate **Phase 2 Hotel PMS** product. Phase 1 maintains strict domain separation and exposes clean, documented APIs/webhooks so Phase 2 can integrate seamlessly without refactoring Phase 1.

---

## 3. Target Customers

- Independent boutique hotels and resorts
- Multi-property hotel groups and chains
- Lodges, guest houses, and serviced apartments
- Hospitality revenue managers and general managers

---

## 4. Target OTA Channels

MINT Phase 1 supports independent channel adapters (via approved OTA APIs or authorized connectivity-provider APIs) for:
1. **Booking.com**
2. **MakeMyTrip (MMT)**
3. **Goibibo**
4. **Agoda**
5. **Expedia**
6. **Airbnb**

---

## 5. Brand & UX Direction

- **Brand Name**: MINT
- **Visual Identity**: Premium, modern hotel technology.
- **Primary Colour**: Dark Green (`#0F3D2E` primary, `#14532D` accents, crisp neutral surfaces).
- **Interface**: Clean, high-density yet uncluttered SaaS dashboard built with Next.js, Tailwind CSS, and `shadcn/ui`, fully responsive across desktop and mobile viewports.

---

## 6. Technology Stack

- **Frontend**: Next.js (App Router), TypeScript, Tailwind CSS, `shadcn/ui`
- **Backend**: NestJS, TypeScript, REST API
- **Database**: PostgreSQL with Prisma ORM
- **Background Jobs & Queues**: Redis + BullMQ
- **Containerization**: Docker & Docker Compose

