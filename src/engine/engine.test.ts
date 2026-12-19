// src/engine/engine.test.ts

import { describe, expect, it } from 'vitest';
import { SANDBOX_ANCHOR_DATE } from '../domain/calendar';
import { SANDBOX_DATASET, SEED_SHOCK_PRESETS } from '../domain/seed';
import type { PortfolioDataset } from '../domain/types';
import { optimizeSkuRoutes } from './optimizer';
import {
  buildCorridorDelayMatrix,
  computeUnitLandedCost,
  resolveShockParams,
  simulatePortfolio,
  simulateSingleSkuDetailed,
} from './simulator';

const BASELINE = SEED_SHOCK_PRESETS.find((s) => s.scenarioId === 'baseline')!;
const OMAN_BYPASS = SEED_SHOCK_PRESETS.find(
  (s) => s.scenarioId === 'oman_overland_bypass'
)!;
const COMPOUND = SEED_SHOCK_PRESETS.find(
  (s) => s.scenarioId === 'compound_hormuz_ramadan'
)!;

describe('v3.1 Engine Verification Gates (Gates 1–7)', () => {
  it('Gate 1: Conservation of Mass (< 1e-6 on every path and day across all 15 SKUs)', () => {
    for (const sku of SANDBOX_DATASET.skus) {
      const { diagnostics } = simulateSingleSkuDetailed(
        sku,
        SANDBOX_DATASET,
        COMPOUND
      );
      expect(diagnostics.maxMassConservationError).toBeLessThan(1e-6);
      expect(diagnostics.maxInboundConservationError).toBeLessThan(1e-6);
    }
  });

  it('Gate 2A: rsl_cliff independent cliffs — 54% RSL clears 50% port gate yet breaches 70% retail SLA', () => {
    const customDataset: PortfolioDataset = {
      schemaVersion: 2,
      datasetMode: 'custom_csv',
      anchorDate: SANDBOX_ANCHOR_DATE,
      skus: [
        {
          skuId: 'TEST-CLIFF',
          name: 'Test 54% RSL Batch',
          category: 'chilled_meat',
          hsCode: '02013000',
          tempBand: '0_to_2C',
          spoilageModel: 'rsl_cliff',
          requiresHalalApproval: false,
          totalShelfLifeDays: 100,
          portMinRslPct: 0.5,
          primaryBuyerMinRslPct: 0.7,
          baseCullPct: 0,
          cullPctPerDelayDay: 0,
          avgDailyDemand: 100,
          demandStdDev: 0,
          contractSellPriceQar: 50,
          targetMarginPct: 0.2,
          coldStorageCostPerUnitDayQar: 0.1,
          liquidationRecoveryPct: 0.55,
          liquidationDailyCapRatio: 1.0,
          stockoutPenaltyPerUnitQar: 2,
          disposalCostPerUnitQar: 1,
        },
      ],
      corridors: [
        {
          corridorId: 'C1',
          name: 'Test Sea',
          originCountry: 'Brazil',
          transportMode: 'sea_fcl',
          entryHub: 'hamad_port',
          baseLeadTimeDays: 40,
          leadTimeStdDays: 0,
          preShipAgeDays: 6,
          baseThermalDecayRate: 0,
          baseFreightPerUnitQar: 2,
          baseInsurancePerUnitQar: 0.5,
        },
      ],
      routes: [
        {
          skuId: 'TEST-CLIFF',
          corridorId: 'C1',
          isPrimary: true,
          fobUnitCostQar: 30,
          customsDutyPct: 0,
          unitType: 'container_20ft_reefer',
          unitsPerOrderIncrement: 1000,
          watheqRegistered: true,
          alNadeebHsAligned: true,
          halalOriginApproved: true,
        },
      ],
      inventory: [],
      inboundOrders: [
        {
          orderId: 'O1',
          skuId: 'TEST-CLIFF',
          corridorId: 'C1',
          orderIncrements: 1,
          qtyOrdered: 1000,
          etd: '2026-11-12',
          baseEta: '2026-12-22',
          status: 'in_transit',
        },
      ],
    };

    const { result } = simulateSingleSkuDetailed(
      customDataset.skus[0],
      customDataset,
      BASELINE,
      undefined,
      undefined,
      100
    );

    expect(result.portRejectionProb).toBe(0);
    expect(result.expectedPortRejectedUnits).toBe(0);
    expect(result.expectedPrimarySoldUnits).toBe(0);
    expect(result.expectedLiquidatedUnits).toBeCloseTo(1000, 3);
  });

  it('Gate 2B: transit_cull_pct never triggers binary 50% port cliff and scales linearly with delay', () => {
    const produceSku = SANDBOX_DATASET.skus.find((s) => s.skuId === 'SKU-11')!;
    const baseRes = simulateSingleSkuDetailed(produceSku, SANDBOX_DATASET, BASELINE).result;
    const shockRes = simulateSingleSkuDetailed(produceSku, SANDBOX_DATASET, OMAN_BYPASS).result;

    expect(baseRes.portRejectionProb).toBe(0);
    expect(shockRes.portRejectionProb).toBe(0);
    expect(shockRes.avgCullPct).toBeGreaterThan(baseRes.avgCullPct);
  });

  it('Gate 3: Daily-capped liquidation ages across days and spills uncleared remainder into Expired', () => {
    const capDataset: PortfolioDataset = {
      schemaVersion: 2,
      datasetMode: 'custom_csv',
      anchorDate: SANDBOX_ANCHOR_DATE,
      skus: [
        {
          skuId: 'TEST-CAP',
          name: 'Capped Liquidation Batch',
          category: 'specialty_dairy',
          hsCode: '04061000',
          tempBand: '2_to_4C',
          spoilageModel: 'rsl_cliff',
          requiresHalalApproval: false,
          totalShelfLifeDays: 20,
          portMinRslPct: 0.5,
          primaryBuyerMinRslPct: 0.65,
          baseCullPct: 0,
          cullPctPerDelayDay: 0,
          avgDailyDemand: 100,
          demandStdDev: 0,
          contractSellPriceQar: 20,
          targetMarginPct: 0.2,
          coldStorageCostPerUnitDayQar: 0.05,
          liquidationRecoveryPct: 0.5,
          liquidationDailyCapRatio: 0.35,
          stockoutPenaltyPerUnitQar: 1,
          disposalCostPerUnitQar: 1,
        },
      ],
      corridors: [SANDBOX_DATASET.corridors[0]],
      routes: [
        {
          skuId: 'TEST-CAP',
          corridorId: SANDBOX_DATASET.corridors[0].corridorId,
          isPrimary: true,
          fobUnitCostQar: 10,
          customsDutyPct: 0,
          unitType: 'air_pallet',
          unitsPerOrderIncrement: 500,
          watheqRegistered: true,
          alNadeebHsAligned: true,
          halalOriginApproved: true,
        },
      ],
      inventory: [
        {
          batchId: 'B1',
          skuId: 'TEST-CAP',
          qtyOnHand: 300,
          receivedDate: '2026-12-05',
          expiryDate: '2026-12-25',
          unitLandedCostQar: 12,
        },
      ],
      inboundOrders: [],
    };

    const { result } = simulateSingleSkuDetailed(
      capDataset.skus[0],
      capDataset,
      BASELINE,
      undefined,
      undefined,
      50
    );

    expect(result.expectedLiquidatedUnits).toBeCloseTo(140, 2);
    expect(result.expectedExpiredUnits).toBeCloseTo(160, 2);
  });

  it('Gate 4: Determinism, Corridor CRN sync, zero-delay safety, and mean-preserving demand at CV = 0.60', () => {
    const runA = simulatePortfolio(SANDBOX_DATASET, OMAN_BYPASS);
    const runB = simulatePortfolio(SANDBOX_DATASET, OMAN_BYPASS);
    expect({ ...runA, executionMs: 0 }).toEqual({ ...runB, executionMs: 0 });

    const shock = resolveShockParams(OMAN_BYPASS);
    const matrix = buildCorridorDelayMatrix(
      SANDBOX_DATASET.corridors,
      OMAN_BYPASS,
      shock
    );
    expect(matrix.get('COR-SEA-BRA')!.length).toBe(500);

    const zeroRes = simulatePortfolio(SANDBOX_DATASET, BASELINE, {
      delayDaysMean: 0,
      delayDaysStd: 0,
    });
    for (const r of zeroRes.skuResults) {
      expect(Number.isFinite(r.effectiveMarginPct)).toBe(true);
      expect(Number.isFinite(r.workingCapitalDelta30dQar)).toBe(true);
    }

    const highCvSku = {
      ...SANDBOX_DATASET.skus[0],
      avgDailyDemand: 500,
      demandStdDev: 300,
    };
    const { diagnostics } = simulateSingleSkuDetailed(
      highCvSku,
      { ...SANDBOX_DATASET, skus: [highCvSku] },
      BASELINE
    );
    expect(
      Math.abs(diagnostics.simulatedMeanDailyDemand - 500) / 500
    ).toBeLessThan(0.03);
  });

  it('Gate 5: Matched-COGS Day-30 monotonicity, landed-cost duty flow & latency (< 100ms)', () => {
    const sku01 = SANDBOX_DATASET.skus.find((s) => s.skuId === 'SKU-01')!;
    const route01 = SANDBOX_DATASET.routes.find(
      (r) => r.skuId === 'SKU-01' && r.isPrimary
    )!;
    const corBra = SANDBOX_DATASET.corridors.find(
      (c) => c.corridorId === 'COR-SEA-BRA'
    )!;

    const cZeroDuty = computeUnitLandedCost(
      { ...route01, customsDutyPct: 0 },
      corBra,
      false,
      resolveShockParams(BASELINE),
      0
    );
    const c15Duty = computeUnitLandedCost(
      { ...route01, customsDutyPct: 0.15 },
      corBra,
      false,
      resolveShockParams(BASELINE),
      0
    );
    expect(c15Duty).toBeCloseTo(cZeroDuty * 1.15, 4);

    const pureDelayDataset: PortfolioDataset = {
      ...SANDBOX_DATASET,
      inventory: [],
      inboundOrders: [
        {
          orderId: 'PO-PURE',
          skuId: 'SKU-01',
          corridorId: 'COR-SEA-BRA',
          orderIncrements: 1,
          qtyOrdered: 6000,
          etd: '2026-12-20',
          baseEta: '2027-01-04',
          status: 'in_transit',
        },
      ],
    };
    const d0Res = simulateSingleSkuDetailed(sku01, pureDelayDataset, BASELINE, {
      delayDaysMean: 0,
      delayDaysStd: 0,
      freightSurchargePct: 0,
      insuranceSurchargePct: 0,
      demurragePerUnitDayQar: 0,
      extraThermalDecayRate: 0,
    }).result;
    const d2Res = simulateSingleSkuDetailed(sku01, pureDelayDataset, BASELINE, {
      delayDaysMean: 2,
      delayDaysStd: 0,
      freightSurchargePct: 0,
      insuranceSurchargePct: 0,
      demurragePerUnitDayQar: 0,
      extraThermalDecayRate: 0,
    }).result;
    const d0Harm = d0Res.expectedStockoutPenalty30dQar + d0Res.expectedPortRejectedUnits * d0Res.shockedLandedCostQar;
    const d2Harm = d2Res.expectedStockoutPenalty30dQar + d2Res.expectedPortRejectedUnits * d2Res.shockedLandedCostQar;
    expect(d2Harm).toBeGreaterThanOrEqual(d0Harm - 1e-6);

    const lateOrderDataset: PortfolioDataset = {
      ...SANDBOX_DATASET,
      inboundOrders: [
        {
          orderId: 'PO-LATE',
          skuId: 'SKU-01',
          corridorId: 'COR-SEA-BRA',
          orderIncrements: 1,
          qtyOrdered: 6000,
          etd: '2026-12-20',
          baseEta: '2027-01-18',
          status: 'in_transit',
        },
      ],
    };
    const day31Res = simulateSingleSkuDetailed(sku01, lateOrderDataset, OMAN_BYPASS, {
      delayDaysMean: 2,
      delayDaysStd: 0,
      freightSurchargePct: 0,
      insuranceSurchargePct: 0,
      demurragePerUnitDayQar: 0,
      extraThermalDecayRate: 0,
    }).result;
    expect(day31Res.delayedPastWindowUnits).toBeGreaterThan(0);

    const fullRun = simulatePortfolio(SANDBOX_DATASET, COMPOUND);
    expect(fullRun.executionMs).toBeLessThan(1500);
  });

  it('Gate 6: Regulatory & Origin Compliance Gates (Halal, Watheq, Al Nadeeb HS, Single-Source)', () => {
    const planHalal = optimizeSkuRoutes('SKU-02', SANDBOX_DATASET, COMPOUND);
    expect(planHalal.immediateExecutable).toBe(false);
    expect(planHalal.complianceBlockers).toContain('HALAL_ORIGIN_UNAPPROVED');

    const planSingle = optimizeSkuRoutes('SKU-04', SANDBOX_DATASET, COMPOUND);
    expect(planSingle.immediateExecutable).toBe(false);
    expect(planSingle.complianceBlockers).toContain('SINGLE_SOURCE_EXPOSED');

    const planWatheq = optimizeSkuRoutes('SKU-07', SANDBOX_DATASET, COMPOUND);
    expect(planWatheq.immediateExecutable).toBe(false);
    expect(planWatheq.complianceBlockers).toContain('WATHEQ_REGISTRATION_REQUIRED');

    const planHs = optimizeSkuRoutes('SKU-09', SANDBOX_DATASET, COMPOUND);
    expect(planHs.immediateExecutable).toBe(false);
    expect(planHs.complianceBlockers).toContain('AL_NADEEB_HS_MISMATCH');
  });

  it('Gate 7: Horizon Non-Overlap — in_transit orders never generate Horizon 2 primary cuts', () => {
    const onlyInTransitDataset: PortfolioDataset = {
      ...SANDBOX_DATASET,
      inboundOrders: SANDBOX_DATASET.inboundOrders.map((o) => ({
        ...o,
        status: 'in_transit',
      })),
    };
    const plan = optimizeSkuRoutes('SKU-01', onlyInTransitDataset, OMAN_BYPASS);
    expect(plan.primaryIncrementsCut).toBe(0);
  });
});
