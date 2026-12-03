# MINT – Revenue Management System

## 1. Purpose

The Revenue Management module analyzes internal hotel performance and external market signals to generate actionable, explainable daily rate recommendations. It **never** auto-publishes rates; all recommendations flow into the **Pricing Approval Workflow**.

---

## 2. Pricing Input Signals

The Pricing Recommendation Engine evaluates six core dimensions per `(propertyId, roomTypeId, ratePlanId, date)`:

1. **Current & Projected Occupancy**: `bookedCount / totalAllotment` for the target date and surrounding shoulder nights.
2. **Booking Pickup Velocity**: Net rooms booked in the last 24h, 7d, and 14d compared against the property's historical booking curve for the same days-to-arrival (DTA).
3. **Demand & Lead Time**: Days-to-arrival (e.g., 0–3 days last-minute vs. 30+ days early bird) and search/demand pressure indicators.
4. **Seasonality & Day-of-Week**: Configurable season calendars (peak, shoulder, off-peak), weekends, and local holidays/events.
5. **Historical Performance**: Same-time-last-year (STLY) ADR, occupancy, and RevPAR benchmarks.
6. **Competitor Rate Analysis**: Median/weighted competitor rate from `competitor_rates` for comparable room categories, respecting property-defined min/max guardrails.

---

## 3. Guardrails & Constraints

Every property/room type can configure:
- **Floor Rate (`minRate`)**: Hard minimum rate; recommendations never drop below this floor.
- **Ceiling Rate (`maxRate`)**: Hard maximum rate; recommendations never exceed this cap.
- **Max Daily Step Change (%)**: Prevents jarring price swings (e.g., max `±25%` per recommendation cycle).

---

## 4. Explainable Output (`reasonsJson`)

Each `PricingRecommendation` stores structured reasons so managers understand *why* a rate is suggested, for example:
- `"Occupancy at 84% (17% above 30-day average)"`
- `"7-day pickup +6 rooms vs. STLY pace"`
- `"Competitor median rate is $145 (+12% above current $129)"`

---

## 5. Competitor Rate Analysis Module

- Managers configure up to `N` local competitor properties (tier-dependent).
- Rates are ingested only from **licensed/authorized market data providers** or manual manager benchmark entry—never via unauthorized scraping.
- Dashboard displays side-by-side MINT rate vs. competitor min/median/max across a 30/60/90-day horizon.

