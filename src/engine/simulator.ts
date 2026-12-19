// src/engine/simulator.ts

import { diffCalendarDays } from '../domain/calendar';
import type {
  DailyTrajectoryPoint,
  InboundOrder,
  InventoryBatch,
  PortfolioDataset,
  PortfolioSimulationSummary,
  RouteComplianceFlag,
  SeverityLevel,
  ShockOverrides,
  ShockScenario,
  SKU,
  SkuCorridorRoute,
  SkuSimulationResult,
  TradeCorridor,
} from '../domain/types';
import {
  createMulberry32,
  createNormalSampler,
  fnv1a32,
  percentile,
  sampleLognormal,
} from './prng';

export const SIMULATION_HORIZON_DAYS = 30;
export const DEFAULT_NUM_PATHS = 500;
const Z_95_SLA = 1.65;

export interface EffectiveShockParams {
  scenarioId: string;
  delayDaysMean: number;
  delayDaysStd: number;
  freightSurchargePct: number;
  insuranceSurchargePct: number;
  demurragePerUnitDayQar: number;
  extraThermalDecayRate: number;
  demandMultiplier: number;
  dsoDragDays: number;
}

export interface SimulationDiagnostics {
  maxMassConservationError: number;
  maxInboundConservationError: number;
  simulatedMeanDailyDemand: number;
}

export interface DetailedSkuSimOutput {
  result: SkuSimulationResult;
  diagnostics: SimulationDiagnostics;
}

export function resolveShockParams(
  scenario: ShockScenario,
  overrides?: ShockOverrides
): EffectiveShockParams {
  return {
    scenarioId: scenario.scenarioId,
    delayDaysMean: Math.max(0, overrides?.delayDaysMean ?? scenario.delayDaysMean),
    delayDaysStd: Math.max(0, overrides?.delayDaysStd ?? scenario.delayDaysStd),
    freightSurchargePct: Math.max(
      0,
      overrides?.freightSurchargePct ?? scenario.freightSurchargePct
    ),
    insuranceSurchargePct: Math.max(
      0,
      overrides?.insuranceSurchargePct ?? scenario.insuranceSurchargePct
    ),
    demurragePerUnitDayQar: Math.max(
      0,
      overrides?.demurragePerUnitDayQar ?? scenario.demurragePerUnitDayQar
    ),
    extraThermalDecayRate: Math.max(
      0,
      overrides?.extraThermalDecayRate ?? scenario.extraThermalDecayRate
    ),
    demandMultiplier: Math.max(
      0.1,
      overrides?.demandMultiplier ?? scenario.demandMultiplier
    ),
    dsoDragDays: Math.max(0, overrides?.dsoDragDays ?? scenario.dsoDragDays),
  };
}

/** v3.1 Patch 1: Dynamic mode + hub matching so custom CSV corridors react to presets. */
export function isCorridorAffected(
  corridor: TradeCorridor,
  scenario: ShockScenario
): boolean {
  if (scenario.affectedCorridorIds && scenario.affectedCorridorIds.length > 0) {
    return scenario.affectedCorridorIds.includes(corridor.corridorId);
  }
  if (scenario.affectedTransportModes.length === 0) return false;
  if (!scenario.affectedTransportModes.includes(corridor.transportMode)) {
    return false;
  }
  if (scenario.affectedEntryHubs && scenario.affectedEntryHubs.length > 0) {
    return scenario.affectedEntryHubs.includes(corridor.entryHub);
  }
  return true;
}

/** Strictly additive physical landed cost per unit (never divided by spoilage). */
export function computeUnitLandedCost(
  route: SkuCorridorRoute,
  corridor: TradeCorridor,
  shocked: boolean,
  shock: EffectiveShockParams,
  delayDays: number
): number {
  const freight = shocked
    ? corridor.baseFreightPerUnitQar * (1 + shock.freightSurchargePct)
    : corridor.baseFreightPerUnitQar;
  const insurance = shocked
    ? corridor.baseInsurancePerUnitQar * (1 + shock.insuranceSurchargePct)
    : corridor.baseInsurancePerUnitQar;
  const demurrage = shocked ? shock.demurragePerUnitDayQar * Math.max(0, delayDays) : 0;
  const duty = (route.fobUnitCostQar + freight + insurance) * route.customsDutyPct;
  return route.fobUnitCostQar + freight + insurance + demurrage + duty;
}

export function evaluateRouteCompliance(
  sku: SKU,
  route: SkuCorridorRoute
): RouteComplianceFlag[] {
  const flags: RouteComplianceFlag[] = [];
  if (!route.watheqRegistered) flags.push('WATHEQ_REGISTRATION_REQUIRED');
  if (!route.alNadeebHsAligned) flags.push('AL_NADEEB_HS_MISMATCH');
  if (sku.requiresHalalApproval && !route.halalOriginApproved) {
    flags.push('HALAL_ORIGIN_UNAPPROVED');
  }
  return flags;
}

export function evaluateSkuComplianceFlags(
  sku: SKU,
  routes: SkuCorridorRoute[]
): RouteComplianceFlag[] {
  const skuRoutes = routes.filter((r) => r.skuId === sku.skuId);
  const backups = skuRoutes.filter((r) => !r.isPrimary);
  if (backups.length === 0) return ['SINGLE_SOURCE_EXPOSED'];

  const hasCompliantBackup = backups.some(
    (b) => evaluateRouteCompliance(sku, b).length === 0
  );
  if (hasCompliantBackup) return ['COMPLIANT'];

  const flagSet = new Set<RouteComplianceFlag>();
  for (const b of backups) {
    for (const f of evaluateRouteCompliance(sku, b)) flagSet.add(f);
  }
  return Array.from(flagSet);
}

/** Pre-draws Corridor-Level Common Random Numbers (CRN) once per corridor. */
export function buildCorridorDelayMatrix(
  corridors: TradeCorridor[],
  scenario: ShockScenario,
  shock: EffectiveShockParams,
  numPaths: number = DEFAULT_NUM_PATHS,
  masterSeed: number = 20261220
): Map<string, Float64Array> {
  const matrix = new Map<string, Float64Array>();
  for (const corridor of corridors) {
    const delays = new Float64Array(numPaths);
    if (isCorridorAffected(corridor, scenario) && shock.delayDaysMean > 0) {
      const seed = fnv1a32(`${masterSeed}|${shock.scenarioId}|${corridor.corridorId}|${shock.delayDaysMean.toFixed(3)}|${shock.delayDaysStd.toFixed(3)}`);
      const nextNormal = createNormalSampler(createMulberry32(seed));
      for (let p = 0; p < numPaths; p++) {
        delays[p] = sampleLognormal(
          shock.delayDaysMean,
          shock.delayDaysStd,
          nextNormal
        );
      }
    }
    matrix.set(corridor.corridorId, delays);
  }
  return matrix;
}

interface ActiveBatch {
  qty: number;
  remainingLife: number;
  unitCost: number;
}

interface InternalRunStats {
  portRejectionProb: number;
  avgCullPct: number;
  primaryBuyerBreachProb: number;
  stockoutProb30d: number;
  expectedPrimarySoldUnits: number;
  expectedLiquidatedUnits: number;
  expectedExpiredUnits: number;
  expectedPortRejectedUnits: number;
  delayedPastWindowUnits: number;
  expectedUnfulfilledUnits: number;
  expectedNetRevenue30dQar: number;
  expectedMatchedCogs30dQar: number;
  expectedOpsLoss30dQar: number;
  expectedStockoutPenalty30dQar: number;
  expectedLostGrossMargin30dQar: number;
  expectedNetProfit30dQar: number;
  dailyTrajectory: DailyTrajectoryPoint[];
  diagnostics: SimulationDiagnostics;
}

function runSkuMonteCarloCore(
  sku: SKU,
  anchorDate: string,
  corridorMap: Map<string, TradeCorridor>,
  routeMap: Map<string, SkuCorridorRoute>,
  initialBatches: InventoryBatch[],
  inboundOrders: InboundOrder[],
  scenario: ShockScenario,
  shock: EffectiveShockParams,
  corridorDelays: Map<string, Float64Array>,
  baselineLandedCostQar: number,
  numPaths: number,
  skuSeed: number
): InternalRunStats {
  const nextNormal = createNormalSampler(createMulberry32(skuSeed));

  const muDEff = sku.avgDailyDemand * shock.demandMultiplier;
  const sigmaDEff = sku.demandStdDev * shock.demandMultiplier;
  const maxDailyLiqQty = muDEff * sku.liquidationDailyCapRatio;

  const baseBatches: ActiveBatch[] = initialBatches
    .map((b) => ({
      qty: Math.max(0, b.qtyOnHand),
      remainingLife: diffCalendarDays(anchorDate, b.expiryDate),
      unitCost: b.unitLandedCostQar,
    }))
    .filter((b) => b.qty > 0);

  const windowOrders = inboundOrders
    .map((o) => ({
      order: o,
      baseEtaDay: diffCalendarDays(anchorDate, o.baseEta),
    }))
    .filter(
      (item) => item.baseEtaDay >= 1 && item.baseEtaDay <= SIMULATION_HORIZON_DAYS
    );

  const dailyPrimary = Array.from(
    { length: SIMULATION_HORIZON_DAYS },
    () => new Float64Array(numPaths)
  );
  const dailyLiq = Array.from(
    { length: SIMULATION_HORIZON_DAYS },
    () => new Float64Array(numPaths)
  );
  const dailyStockoutCount = new Float64Array(SIMULATION_HORIZON_DAYS);

  let sumPrimarySold = 0;
  let sumLiquidated = 0;
  let sumExpired = 0;
  let sumPortRejected = 0;
  let sumDelayedPastWindow = 0;
  let sumUnfulfilled = 0;
  let sumNetRevenue = 0;
  let sumMatchedCogs = 0;
  let sumOpsLoss = 0;
  let sumStockoutPenalty = 0;
  let sumLostGrossMargin = 0;
  let sumNetProfit = 0;

  let pathsWithStockout = 0;
  let pathsWithBuyerBreach = 0;
  let totalOrderEvents = 0;
  let portRejectedOrderEvents = 0;
  let sumCullFractionAcrossOrders = 0;

  let maxMassConservationError = 0;
  let maxInboundConservationError = 0;
  let sumTotalSimulatedDemand = 0;

  for (let p = 0; p < numPaths; p++) {
    const active: ActiveBatch[] = baseBatches.map((b) => ({ ...b }));

    const arrivalsByDay: Map<number, ActiveBatch[]> = new Map();
    let pathPortRejectedQty = 0;
    let pathPortRejectedCogs = 0;
    let pathDelayedPastWindowQty = 0;
    let pathBuyerBreached = false;

    for (const { order, baseEtaDay } of windowOrders) {
      const corridor = corridorMap.get(order.corridorId);
      const route = routeMap.get(`${sku.skuId}|${order.corridorId}`);
      if (!corridor || !route) continue;

      totalOrderEvents++;
      const affected = isCorridorAffected(corridor, scenario);
      const delayDays = affected
        ? (corridorDelays.get(corridor.corridorId)?.[p] ?? 0)
        : 0;
      const extraThermal = affected ? shock.extraThermalDecayRate : 0;
      const shockedLeadTime = corridor.baseLeadTimeDays + delayDays;

      const calendarRslDays =
        sku.totalShelfLifeDays - corridor.preShipAgeDays - shockedLeadTime;
      const physicalRslDays =
        sku.totalShelfLifeDays -
        corridor.preShipAgeDays -
        shockedLeadTime * (1 + corridor.baseThermalDecayRate + extraThermal);

      const unitLandedCost = computeUnitLandedCost(
        route,
        corridor,
        affected,
        shock,
        delayDays
      );

      let portRejectedQty = 0;
      let clearedQty = 0;
      let clearedRslDays = 0;

      if (sku.spoilageModel === 'rsl_cliff') {
        const calRslPct = calendarRslDays / Math.max(1, sku.totalShelfLifeDays);
        if (calRslPct < sku.portMinRslPct || physicalRslDays <= 0) {
          portRejectedQty = order.qtyOrdered;
          clearedQty = 0;
          portRejectedOrderEvents++;
        } else {
          portRejectedQty = 0;
          clearedQty = order.qtyOrdered;
          clearedRslDays = Math.min(calendarRslDays, physicalRslDays);
        }
      } else {
        let cullPct =
          sku.baseCullPct +
          delayDays * sku.cullPctPerDelayDay * (1 + extraThermal);
        if (physicalRslDays <= 0) cullPct = 1;
        cullPct = Math.max(0, Math.min(1, cullPct));
        sumCullFractionAcrossOrders += cullPct;
        portRejectedQty = order.qtyOrdered * cullPct;
        clearedQty = order.qtyOrdered - portRejectedQty;
        clearedRslDays = Math.max(0, physicalRslDays);
      }

      const inboundErr = Math.abs(
        order.qtyOrdered - (clearedQty + portRejectedQty)
      );
      if (inboundErr > maxInboundConservationError) {
        maxInboundConservationError = inboundErr;
      }

      pathPortRejectedQty += portRejectedQty;
      pathPortRejectedCogs += portRejectedQty * unitLandedCost;

      if (clearedQty > 0) {
        const actualEtaDay = baseEtaDay + Math.round(delayDays);
        if (actualEtaDay <= SIMULATION_HORIZON_DAYS) {
          const arrivalDay = Math.max(1, actualEtaDay);
          const list = arrivalsByDay.get(arrivalDay) ?? [];
          list.push({
            qty: clearedQty,
            remainingLife: clearedRslDays,
            unitCost: unitLandedCost,
          });
          arrivalsByDay.set(arrivalDay, list);
        } else {
          pathDelayedPastWindowQty += clearedQty;
        }
      }
    }

    let pathPrimarySold = 0;
    let pathLiquidated = 0;
    let pathExpired = 0;
    let pathUnfulfilled = 0;
    let pathMatchedCogs = pathPortRejectedCogs;
    let pathColdStorageCost = 0;
    let pathHadStockout = false;

    for (let day = 1; day <= SIMULATION_HORIZON_DAYS; day++) {
      let dayStartStock = 0;
      for (let i = 0; i < active.length; i++) dayStartStock += active[i].qty;

      for (let i = 0; i < active.length; i++) {
        active[i].remainingLife -= 1;
      }

      let clearedInboundToday = 0;
      const arrivals = arrivalsByDay.get(day);
      if (arrivals) {
        for (const batch of arrivals) {
          active.push(batch);
          clearedInboundToday += batch.qty;
        }
      }

      let expiredToday = 0;
      for (let i = active.length - 1; i >= 0; i--) {
        if (active[i].remainingLife <= 0) {
          expiredToday += active[i].qty;
          pathMatchedCogs += active[i].qty * active[i].unitCost;
          active.splice(i, 1);
        }
      }

      active.sort((a, b) => a.remainingLife - b.remainingLife);
      const primaryIndices: number[] = [];
      const liqIndices: number[] = [];
      for (let i = 0; i < active.length; i++) {
        const rslRatio = active[i].remainingLife / Math.max(1, sku.totalShelfLifeDays);
        if (rslRatio >= sku.primaryBuyerMinRslPct) {
          primaryIndices.push(i);
        } else {
          liqIndices.push(i);
          if (active[i].qty > 1e-9) pathBuyerBreached = true;
        }
      }

      const demandToday = sampleLognormal(muDEff, sigmaDEff, nextNormal);
      sumTotalSimulatedDemand += demandToday;

      let remainingDemand = demandToday;
      let primarySoldToday = 0;
      for (const idx of primaryIndices) {
        if (remainingDemand <= 1e-12) break;
        const batch = active[idx];
        const taken = Math.min(batch.qty, remainingDemand);
        batch.qty -= taken;
        remainingDemand -= taken;
        primarySoldToday += taken;
        pathMatchedCogs += taken * batch.unitCost;
      }

      const unfulfilledToday = Math.max(0, remainingDemand);
      if (unfulfilledToday > 1e-6) {
        pathHadStockout = true;
        dailyStockoutCount[day - 1] += 1;
      }

      let remainingLiqCap = maxDailyLiqQty;
      let liquidatedToday = 0;
      for (const idx of liqIndices) {
        if (remainingLiqCap <= 1e-12) break;
        const batch = active[idx];
        const taken = Math.min(batch.qty, remainingLiqCap);
        batch.qty -= taken;
        remainingLiqCap -= taken;
        liquidatedToday += taken;
        pathMatchedCogs += taken * batch.unitCost;
      }

      let dayEndStock = 0;
      let endPrimaryStock = 0;
      let endLiqStock = 0;
      for (let i = active.length - 1; i >= 0; i--) {
        if (active[i].qty <= 1e-12) {
          active.splice(i, 1);
        } else {
          dayEndStock += active[i].qty;
          const rslRatio =
            active[i].remainingLife / Math.max(1, sku.totalShelfLifeDays);
          if (rslRatio >= sku.primaryBuyerMinRslPct) {
            endPrimaryStock += active[i].qty;
          } else {
            endLiqStock += active[i].qty;
          }
        }
      }

      const massErr = Math.abs(
        dayStartStock +
          clearedInboundToday -
          (primarySoldToday + liquidatedToday + expiredToday + dayEndStock)
      );
      if (massErr > maxMassConservationError) {
        maxMassConservationError = massErr;
      }

if (day < SIMULATION_HORIZON_DAYS) {
              pathColdStorageCost += dayEndStock * sku.coldStorageCostPerUnitDayQar;
      }

      pathPrimarySold += primarySoldToday;
      pathLiquidated += liquidatedToday;
      pathExpired += expiredToday;
      pathUnfulfilled += unfulfilledToday;

      dailyPrimary[day - 1][p] = endPrimaryStock;
      dailyLiq[day - 1][p] = endLiqStock;
    }

    if (pathHadStockout) pathsWithStockout++;
    if (pathBuyerBreached) pathsWithBuyerBreach++;

    const pathRevenue =
      pathPrimarySold * sku.contractSellPriceQar +
      pathLiquidated * sku.contractSellPriceQar * sku.liquidationRecoveryPct;
    const pathDisposalCost =
      (pathPortRejectedQty + pathExpired) * sku.disposalCostPerUnitQar;
    const pathOpsLoss = pathColdStorageCost + pathDisposalCost;
    const pathStockoutPen = pathUnfulfilled * sku.stockoutPenaltyPerUnitQar;
    const pathLostGm =
      pathUnfulfilled * Math.max(0, sku.contractSellPriceQar - baselineLandedCostQar);
    const pathNetProfit =
      pathRevenue - pathMatchedCogs - pathOpsLoss - pathStockoutPen;

    sumPrimarySold += pathPrimarySold;
    sumLiquidated += pathLiquidated;
    sumExpired += pathExpired;
    sumPortRejected += pathPortRejectedQty;
    sumDelayedPastWindow += pathDelayedPastWindowQty;
    sumUnfulfilled += pathUnfulfilled;
    sumNetRevenue += pathRevenue;
    sumMatchedCogs += pathMatchedCogs;
    sumOpsLoss += pathOpsLoss;
    sumStockoutPenalty += pathStockoutPen;
    sumLostGrossMargin += pathLostGm;
    sumNetProfit += pathNetProfit;
  }

  const dailyTrajectory: DailyTrajectoryPoint[] = [];
  for (let d = 0; d < SIMULATION_HORIZON_DAYS; d++) {
    dailyTrajectory.push({
      day: d + 1,
      primaryP10: percentile(dailyPrimary[d], 0.1),
      primaryP50: percentile(dailyPrimary[d], 0.5),
      primaryP90: percentile(dailyPrimary[d], 0.9),
      liquidationP50: percentile(dailyLiq[d], 0.5),
      stockoutProb: dailyStockoutCount[d] / numPaths,
    });
  }

  return {
    portRejectionProb:
      sku.spoilageModel === 'rsl_cliff' && totalOrderEvents > 0
        ? portRejectedOrderEvents / totalOrderEvents
        : 0,
    avgCullPct:
      sku.spoilageModel === 'transit_cull_pct' && totalOrderEvents > 0
        ? sumCullFractionAcrossOrders / totalOrderEvents
        : 0,
    primaryBuyerBreachProb: pathsWithBuyerBreach / numPaths,
    stockoutProb30d: pathsWithStockout / numPaths,
    expectedPrimarySoldUnits: sumPrimarySold / numPaths,
    expectedLiquidatedUnits: sumLiquidated / numPaths,
    expectedExpiredUnits: sumExpired / numPaths,
    expectedPortRejectedUnits: sumPortRejected / numPaths,
    delayedPastWindowUnits: sumDelayedPastWindow / numPaths,
    expectedUnfulfilledUnits: sumUnfulfilled / numPaths,
    expectedNetRevenue30dQar: sumNetRevenue / numPaths,
    expectedMatchedCogs30dQar: sumMatchedCogs / numPaths,
    expectedOpsLoss30dQar: sumOpsLoss / numPaths,
    expectedStockoutPenalty30dQar: sumStockoutPenalty / numPaths,
    expectedLostGrossMargin30dQar: sumLostGrossMargin / numPaths,
    expectedNetProfit30dQar: sumNetProfit / numPaths,
    dailyTrajectory,
    diagnostics: {
      maxMassConservationError,
      maxInboundConservationError,
      simulatedMeanDailyDemand:
        sumTotalSimulatedDemand / (numPaths * SIMULATION_HORIZON_DAYS),
    },
  };
}

const ZERO_SHOCK_SCENARIO: ShockScenario = {
  scenarioId: 'baseline_ref',
  name: 'Baseline Reference',
  description: 'Internal zero-shock baseline comparator',
  affectedTransportModes: [],
  delayDaysMean: 0,
  delayDaysStd: 0,
  freightSurchargePct: 0,
  insuranceSurchargePct: 0,
  demurragePerUnitDayQar: 0,
  extraThermalDecayRate: 0,
  demandMultiplier: 1.0,
  dsoDragDays: 0,
};

export function simulateSingleSkuDetailed(
  sku: SKU,
  dataset: PortfolioDataset,
  scenario: ShockScenario,
  overrides?: ShockOverrides,
  corridorDelaysInput?: Map<string, Float64Array>,
  numPaths: number = DEFAULT_NUM_PATHS,
  masterSeed: number = 20261220
): DetailedSkuSimOutput {
  const shock = resolveShockParams(scenario, overrides);
  const corridorMap = new Map(dataset.corridors.map((c) => [c.corridorId, c]));
  const routeMap = new Map(
    dataset.routes.map((r) => [`${r.skuId}|${r.corridorId}`, r])
  );
  if (sku.totalShelfLifeDays <= 0) {
    throw new Error(`SKU ${sku.skuId} has invalid totalShelfLifeDays: ${sku.totalShelfLifeDays}`);
  }

  const primaryRoute =
    dataset.routes.find((r) => r.skuId === sku.skuId && r.isPrimary) ??
    dataset.routes.find((r) => r.skuId === sku.skuId);
  if (!primaryRoute) {
    throw new Error(`SKU ${sku.skuId} has no configured SkuCorridorRoute`);
  }
  const primaryCorridor = corridorMap.get(primaryRoute.corridorId);
  if (!primaryCorridor) {
    throw new Error(
      `Corridor ${primaryRoute.corridorId} missing for SKU ${sku.skuId}`
    );
  }

  const skuBatches = dataset.inventory.filter((b) => b.skuId === sku.skuId);
  const skuOrders = dataset.inboundOrders.filter((o) => o.skuId === sku.skuId);

  const corridorDelays =
    corridorDelaysInput ??
    buildCorridorDelayMatrix(
      dataset.corridors,
      scenario,
      shock,
      numPaths,
      masterSeed
    );

  const zeroShockParams = resolveShockParams(ZERO_SHOCK_SCENARIO);
  const zeroDelays = new Map<string, Float64Array>();
  for (const c of dataset.corridors) {
    zeroDelays.set(c.corridorId, new Float64Array(numPaths));
  }

  const baselineLandedCostQar = computeUnitLandedCost(
    primaryRoute,
    primaryCorridor,
    false,
    zeroShockParams,
    0
  );
  const primaryAffected = isCorridorAffected(primaryCorridor, scenario);
  const shockedLandedCostQar = computeUnitLandedCost(
    primaryRoute,
    primaryCorridor,
    primaryAffected,
    shock,
    primaryAffected ? shock.delayDaysMean : 0
  );

  const skuSeed = fnv1a32(`${masterSeed}|${dataset.anchorDate}|${sku.skuId}`);

  const baseStats = runSkuMonteCarloCore(
    sku,
    dataset.anchorDate,
    corridorMap,
    routeMap,
    skuBatches,
    skuOrders,
    ZERO_SHOCK_SCENARIO,
    zeroShockParams,
    zeroDelays,
    baselineLandedCostQar,
    numPaths,
    skuSeed
  );

  const shockStats = runSkuMonteCarloCore(
    sku,
    dataset.anchorDate,
    corridorMap,
    routeMap,
    skuBatches,
    skuOrders,
    scenario,
    shock,
    corridorDelays,
    baselineLandedCostQar,
    numPaths,
    skuSeed
  );

  const muDBase = sku.avgDailyDemand;
  const sigmaDBase = sku.demandStdDev;
  const muDEff = sku.avgDailyDemand * shock.demandMultiplier;
  const sigmaDEff = sku.demandStdDev * shock.demandMultiplier;

  const muLBase = primaryCorridor.baseLeadTimeDays;
  const sigmaLBase = primaryCorridor.leadTimeStdDays;
  const muLShock =
    muLBase + (primaryAffected ? shock.delayDaysMean : 0);
  const sigmaLShock = Math.sqrt(
    sigmaLBase * sigmaLBase +
      (primaryAffected ? shock.delayDaysStd * shock.delayDaysStd : 0)
  );

  const extraThermal = primaryAffected ? shock.extraThermalDecayRate : 0;
  const expectedCalRsl = Math.max(
    0,
    sku.totalShelfLifeDays - primaryCorridor.preShipAgeDays - muLShock
  );
  const expectedPhysRsl = Math.max(
    0,
    sku.totalShelfLifeDays -
      primaryCorridor.preShipAgeDays -
      muLShock * (1 + primaryCorridor.baseThermalDecayRate + extraThermal)
  );
  const expectedClearedRsl = Math.min(expectedCalRsl, expectedPhysRsl);

  const wSell =
    sku.spoilageModel === 'rsl_cliff'
      ? Math.max(
          0,
          expectedClearedRsl - sku.primaryBuyerMinRslPct * sku.totalShelfLifeDays
        )
      : Math.max(0, expectedPhysRsl);

  const ssBaseRaw =
    Z_95_SLA *
    Math.sqrt(
      muLBase * sigmaDBase * sigmaDBase +
        muDBase * muDBase * sigmaLBase * sigmaLBase
    );
  const ssShockRaw =
    Z_95_SLA *
    Math.sqrt(
      muLShock * sigmaDEff * sigmaDEff +
        muDEff * muDEff * sigmaLShock * sigmaLShock
    );

  const maxFeasibleSs = muDEff * Math.max(0, wSell - 2);
  const feasibleSafetyStockUnits = Math.min(ssShockRaw, maxFeasibleSs);
  const ssBaseFeasible = Math.min(
    ssBaseRaw,
    muDBase * Math.max(0, sku.totalShelfLifeDays - 2)
  );

  const qIn30d = skuOrders
    .filter((o) => {
      const eta = diffCalendarDays(dataset.anchorDate, o.baseEta);
      return eta >= 1 && eta <= SIMULATION_HORIZON_DAYS;
    })
    .reduce((acc, o) => acc + o.qtyOrdered, 0);

  const pipelineCashDeltaQar =
    muDEff * muLShock * shockedLandedCostQar -
    muDBase * muLBase * baselineLandedCostQar;
  const workingCapitalDelta30dQar =
    (feasibleSafetyStockUnits - ssBaseFeasible) * shockedLandedCostQar +
    pipelineCashDeltaQar +
    qIn30d * (shockedLandedCostQar - baselineLandedCostQar);
  const liquidityDragQar = muDEff * sku.contractSellPriceQar * shock.dsoDragDays;

  const baselineRevenue30dQar =
    baseStats.expectedNetRevenue30dQar > 1e-6
      ? baseStats.expectedNetRevenue30dQar
      : muDBase * SIMULATION_HORIZON_DAYS * sku.contractSellPriceQar;

  const realizedMarginPct =
    shockStats.expectedNetRevenue30dQar > 1e-6
      ? shockStats.expectedNetProfit30dQar / shockStats.expectedNetRevenue30dQar
      : 0;
  const effectiveMarginPct = realizedMarginPct;
  const lotCosts = skuBatches.map((b) => b.unitLandedCostQar);
  const lotCostSpreadQar =
    lotCosts.length > 1 ? Math.max(...lotCosts) - Math.min(...lotCosts) : 0;

  const marginErosionQar = Math.max(
    0,
    baseStats.expectedNetProfit30dQar - shockStats.expectedNetProfit30dQar
  );

  const unviableCorridor =
    sku.spoilageModel === 'rsl_cliff'
      ? shockStats.portRejectionProb > 0.8
      : shockStats.avgCullPct > 0.6;

  let severity: SeverityLevel = 'SAFE';
  if (
    unviableCorridor ||
    shockStats.portRejectionProb >= 0.25 ||
    shockStats.stockoutProb30d >= 0.4 ||
    effectiveMarginPct < sku.targetMarginPct * 0.5
  ) {
    severity = 'CRITICAL';
  } else if (
    shockStats.portRejectionProb > 0.05 ||
    shockStats.avgCullPct >= 0.15 ||
    shockStats.stockoutProb30d >= 0.15 ||
    effectiveMarginPct < sku.targetMarginPct * 0.85
  ) {
    severity = 'WARNING';
  }

  return {
    result: {
      skuId: sku.skuId,
      seed: skuSeed,
      portRejectionProb: shockStats.portRejectionProb,
      avgCullPct: shockStats.avgCullPct,
      primaryBuyerBreachProb: shockStats.primaryBuyerBreachProb,
      stockoutProb30d: shockStats.stockoutProb30d,
      expectedPrimarySoldUnits: shockStats.expectedPrimarySoldUnits,
      expectedLiquidatedUnits: shockStats.expectedLiquidatedUnits,
      expectedExpiredUnits: shockStats.expectedExpiredUnits,
      expectedPortRejectedUnits: shockStats.expectedPortRejectedUnits,
      delayedPastWindowUnits: shockStats.delayedPastWindowUnits,
      expectedUnfulfilledUnits: shockStats.expectedUnfulfilledUnits,
      baselineLandedCostQar,
      shockedLandedCostQar,
      costVariancePerUnitQar: shockedLandedCostQar - baselineLandedCostQar,
      baselineRevenue30dQar,
      expectedNetRevenue30dQar: shockStats.expectedNetRevenue30dQar,
      expectedMatchedCogs30dQar: shockStats.expectedMatchedCogs30dQar,
      expectedOpsLoss30dQar: shockStats.expectedOpsLoss30dQar,
      expectedStockoutPenalty30dQar: shockStats.expectedStockoutPenalty30dQar,
      expectedLostGrossMargin30dQar: shockStats.expectedLostGrossMargin30dQar,
      expectedNetProfit30dQar: shockStats.expectedNetProfit30dQar,
      baselineNetProfit30dQar: baseStats.expectedNetProfit30dQar,
      marginErosionQar,
      realizedMarginPct,
      effectiveMarginPct,
      pipelineCashDeltaQar,
      workingCapitalDelta30dQar,
      liquidityDragQar,
      lotCostSpreadQar,
      feasibleSafetyStockUnits,
      unviableCorridor,
      severity,
      complianceFlags: evaluateSkuComplianceFlags(sku, dataset.routes),
      dailyTrajectory: shockStats.dailyTrajectory,
    },
    diagnostics: shockStats.diagnostics,
  };
}

export function simulatePortfolio(
  dataset: PortfolioDataset,
  scenario: ShockScenario,
  overrides?: ShockOverrides,
  numPaths: number = DEFAULT_NUM_PATHS,
  masterSeed: number = 20261220
): PortfolioSimulationSummary {
  const t0 = performance.now();
  const shock = resolveShockParams(scenario, overrides);
  const corridorDelays = buildCorridorDelayMatrix(
    dataset.corridors,
    scenario,
    shock,
    numPaths,
    masterSeed
  );

  const skuResults: SkuSimulationResult[] = dataset.skus.map((sku) =>
    simulateSingleSkuDetailed(
      sku,
      dataset,
      scenario,
      overrides,
      corridorDelays,
      numPaths,
      masterSeed
    ).result
  );

  skuResults.sort((a, b) => {
    const riskA =
      a.marginErosionQar + a.expectedStockoutPenalty30dQar + a.expectedOpsLoss30dQar;
    const riskB =
      b.marginErosionQar + b.expectedStockoutPenalty30dQar + b.expectedOpsLoss30dQar;
    return riskB - riskA;
  });

  let totalMarginErosionQar = 0;
  let totalPortAndExpiryLossQar = 0;
  let totalStockoutPenaltyQar = 0;
  let totalWorkingCapitalDelta30dQar = 0;
  let totalPipelineCashDeltaQar = 0;
  let totalLiquidityDragQar = 0;
  let criticalSkuCount = 0;
  let warningSkuCount = 0;
  let unviableCorridorCount = 0;

  for (const r of skuResults) {
    totalMarginErosionQar += r.marginErosionQar;
    totalPortAndExpiryLossQar +=
      (r.expectedPortRejectedUnits + r.expectedExpiredUnits) *
        r.shockedLandedCostQar +
      r.expectedOpsLoss30dQar;
    totalStockoutPenaltyQar += r.expectedStockoutPenalty30dQar;
    totalWorkingCapitalDelta30dQar += r.workingCapitalDelta30dQar;
    totalPipelineCashDeltaQar += r.pipelineCashDeltaQar;
    totalLiquidityDragQar += r.liquidityDragQar;
    if (r.severity === 'CRITICAL') criticalSkuCount++;
    if (r.severity === 'WARNING') warningSkuCount++;
    if (r.unviableCorridor) unviableCorridorCount++;
  }

  return {
    scenarioId: shock.scenarioId,
    anchorDate: dataset.anchorDate,
    executionMs: Math.round((performance.now() - t0) * 100) / 100,
    totalMarginErosionQar,
    totalPortAndExpiryLossQar,
    totalStockoutPenaltyQar,
    totalWorkingCapitalDelta30dQar,
    totalPipelineCashDeltaQar,
    totalLiquidityDragQar,
    criticalSkuCount,
    warningSkuCount,
    unviableCorridorCount,
    skuResults,
  };
}
