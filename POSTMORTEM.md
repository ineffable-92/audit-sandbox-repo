# Postmortem: Deterministic Perishables Simulation Engine (v3.2)

## Summary
Deterministic, FNV-1a/CRN-seeded 30-day Monte Carlo simulation and route-compliance engine in TypeScript (`src/domain/`, `src/engine/`) built around Doha perishable imports. Core invariants and adversarial CFO fixes are verified, but a hostile persona panel (Category Manager, Customs Broker, CFO) ruled it **not** a viable QSTP Accelerate or standalone Doha SaaS wedge without live ERP/GRN/port telemetry and buyer distribution. Kept as a portfolio artifact demonstrating invariant testing and accounting skepticism.

## What Held
- **Determinism & CRN pairing:** FNV-1a + Mulberry32 seeding with corridor-level Common Random Numbers for paired baseline-vs-shock comparisons.
- **Intra-day mass conservation:** FEFO shelf-life ordering and daily balance checks (`maxMassConservationError < 1e-6`).
- **Compliance gating (v3.2):** `optimizeSkuRoutes` vetoes non-compliant backup routes from winning executable profit gain and isolates blocked upside into `blockedCandidateGainQar`.

## What Broke Under Audit (v3.1 -> v3.2)
- **Day-30 truncation arbitrage:** Post-window/delayed units now surface explicitly via `delayedPastWindowUnits` instead of silently disappearing.
- **Cross-state margin denominator:** Replaced with `realizedMarginPct` (`0` when realized shocked revenue is `<= 1e-6`).
- **Working-capital ratchet:** Removed upward-only `Math.max(0, ...)` distortion from `pipelineCashDeltaQar` and signed `workingCapitalDelta30dQar`; split out `liquidityDragQar` and `lotCostSpreadQar`.

## Known Limitations
- No live Hamad Port / HIA / Abu Samra slot, reefer-plug, or Al Nadeeb/MoPH feeds.
- No lot-level ERP reconciliation for split holds, unposted GRNs, retroactive rebates, or L/C/FX settlement.
- 30-day cutoff still requires explicit disclosure in any financial review.

## Verification
- `npm run typecheck`
- `npm test`
