# Deterministic Supply-Chain Audit Sandbox (v3.2)

Client-side, deterministic 30-day Monte Carlo simulation and route-compliance engine in TypeScript (`src/domain/`, `src/engine/`) with a read-only Web Worker UI shell (`src/audit.worker.ts`, `ui-shell/workerBridge.ts`).

> **Scope & Honest Caveat:** Built around Doha perishable-import stress tests as an engineering-rigor case study—**not** an ERP or production customs/WMS platform. See [`POSTMORTEM.md`](./POSTMORTEM.md) for the hostile persona audit findings, v3.1 to v3.2 accounting fixes, and why the QSTP/SaaS path was closed.

## What's Inside
- **Frozen Math Core (`src/domain/`, `src/engine/`):** FNV-1a + Mulberry32 seeding, corridor-level Common Random Numbers (CRN), multi-lot FEFO, `rsl_cliff` vs. `transit_cull_pct`, and compliance gating (`WATHEQ_REGISTRATION_REQUIRED`, `AL_NADEEB_HS_MISMATCH`, `HALAL_ORIGIN_UNAPPROVED`, `SINGLE_SOURCE_EXPOSED`).
- **Adversarial CFO Suite (`src/engine/adversarial.audit.test.ts`):** Guards against compliance-bypassing route swaps, off-window/Day-31+ truncation, cross-state margin ratios, and upward-only working-capital ratchets.
- **Read-Only Worker Shell (`src/App.tsx`, `src/audit.worker.ts`):** Executes 300-path runs off the main thread with a monotonic `requestId` guard so rapid slider updates never render stale results.

## Local Verification
- `npm ci`
- `npx tsc --noEmit -p tsconfig.build.json`
- `npm test`
- `npx vite build`

## Live Demo
- **Sandbox:** https://ineffable-92.github.io/audit-sandbox-repo/
- **Smoke Check (`day29_slip`, `Delay Mean: 8d`):** 113.9 ms off-main-thread Web Worker run — `Critical SKUs: 15`, `Pipeline Cash Δ: 3,149,196 QAR`, `Signed WC Δ: 3,385,590 QAR`, `SKU-01 Realized Margin: -70.7%`, `SKU-01 Delayed >30d: 6000`, `SKU-02 Blocked Gain: 0 QAR`.

## Why This Exists (Portfolio Value)
- **Auditability over feature theater:** Frozen `v3.2` deterministic math core, adversarial tests, and [`POSTMORTEM.md`](./POSTMORTEM.md) documenting the `v3.1` → `v3.2` accounting fixes.
- **Systems & CI hygiene:** Non-blocking Web Worker with a `requestId` stale-run guard, plus a GitHub Actions SHA-256 tarball-fetch workaround to deploy static `dist/` at zero hosting cost.
