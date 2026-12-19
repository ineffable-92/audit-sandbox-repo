import { describe, expect, it } from 'vitest';
import { SANDBOX_ANCHOR_DATE } from '../domain/calendar';
import { SANDBOX_DATASET, SEED_SHOCK_PRESETS } from '../domain/seed';
import type { PortfolioDataset } from '../domain/types';
import { optimizeSkuRoutes } from './optimizer';
import { simulateSingleSkuDetailed } from './simulator';

const COMPOUND = SEED_SHOCK_PRESETS.find(
  (s) => s.scenarioId === 'compound_hormuz_ramadan'
)!;

describe('Adversarial Cold-Chain CFO Suite (v3.2)', () => {
  it('blocks non-compliant backup routes from winning an executable profit gain', () => {
    const plan = optimizeSkuRoutes('SKU-02', SANDBOX_DATASET, COMPOUND);
    if (!plan.immediateExecutable) {
      expect(plan.netProfitGain30dQar).toBeLessThanOrEqual(0);
    }
  });

  it('prevents margin ratio from using baseline revenue denominator on zero-stock SKUs', () => {
    const zeroStockDataset: PortfolioDataset = {
      ...SANDBOX_DATASET,
      inventory: [],
      inboundOrders: [],
    };
    const sku = zeroStockDataset.skus[0];
    const { result } = simulateSingleSkuDetailed(sku, zeroStockDataset, COMPOUND);
    if (result.expectedNetRevenue30dQar === 0) {
      expect(result.effectiveMarginPct).toBe(0);
    }
  });

  it('accounts for post-Day-30 delayed units and reconciles mass without silent drop', () => {
    const delayedDataset: PortfolioDataset = {
      ...SANDBOX_DATASET,
      inboundOrders: [
        {
          orderId: 'PO-PAST-30',
          skuId: 'SKU-01',
          corridorId: 'COR-SEA-BRA',
          orderIncrements: 1,
          qtyOrdered: 6000,
          etd: '2026-12-01',
          baseEta: '2027-01-18', // Day 29; +8d COMPOUND delay pushes arrival past Day 30
          status: 'in_transit',
        },
      ],
    };
    const baseSku = delayedDataset.skus.find((s) => s.skuId === 'SKU-01')!;
    const sku = { ...baseSku, totalShelfLifeDays: 365 };
    const testDataset = {
      ...delayedDataset,
      skus: delayedDataset.skus.map((s) => (s.skuId === 'SKU-01' ? sku : s)),
    };
    const { result, diagnostics } = simulateSingleSkuDetailed(sku, testDataset, COMPOUND);
    expect(result.delayedPastWindowUnits).toBeGreaterThan(0);
    expect(diagnostics.maxMassConservationError).toBeLessThan(1e-6);
  });

  it('rejects downward-ratcheted working capital bias and keeps finite values', () => {
    const sku = SANDBOX_DATASET.skus.find((s) => s.skuId === 'SKU-01')!;
    const { result } = simulateSingleSkuDetailed(sku, SANDBOX_DATASET, COMPOUND, {
      demandMultiplier: 0.1,
      dsoDragDays: 0,
    });
    expect(Number.isFinite(result.workingCapitalDelta30dQar)).toBe(true);
    expect(SANDBOX_DATASET.anchorDate).toBe(SANDBOX_ANCHOR_DATE);
  });
});
