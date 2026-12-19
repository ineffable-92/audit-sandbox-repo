// src/domain/types.ts

export type PerishableCategory =
  | 'chilled_meat'
  | 'imported_seafood'
  | 'specialty_dairy'
  | 'imported_produce'
  | 'frozen_protein';

export type SpoilageModel = 'rsl_cliff' | 'transit_cull_pct';

export type TempBand = '0_to_2C' | '2_to_4C' | '4_to_8C' | 'minus_18C';

export type TransportMode =
  | 'sea_fcl'
  | 'sea_lcl'
  | 'air_pallet'
  | 'overland_truck';

export type EntryHub = 'hamad_port' | 'hamad_airport' | 'abu_samra';

export type OrderUnitType =
  | 'container_40ft_reefer'
  | 'container_20ft_reefer'
  | 'air_pallet'
  | 'reefer_truck';

export type InboundOrderStatus = 'in_transit' | 'rerouted' | 'planned';

export type SeverityLevel = 'CRITICAL' | 'WARNING' | 'SAFE';

export type RouteComplianceFlag =
  | 'COMPLIANT'
  | 'WATHEQ_REGISTRATION_REQUIRED'
  | 'AL_NADEEB_HS_MISMATCH'
  | 'HALAL_ORIGIN_UNAPPROVED'
  | 'SINGLE_SOURCE_EXPOSED';

export interface SKU {
  skuId: string;
  name: string;
  nameAr?: string;
  category: PerishableCategory;
  hsCode: string; // 8-digit GCC HS code string (leading zeros preserved)
  tempBand: TempBand;
  spoilageModel: SpoilageModel;
  requiresHalalApproval: boolean;
  totalShelfLifeDays: number;
  // Independent thresholds (no buyer < port constraint)
  portMinRslPct: number; // Used when spoilageModel === 'rsl_cliff'
  primaryBuyerMinRslPct: number; // Commercial SLA (e.g., 0.65-0.75 retail, 0.35-0.45 HoReCa)
  baseCullPct: number; // Baseline unloading cull (for 'transit_cull_pct')
  cullPctPerDelayDay: number; // Incremental transit shrinkage per delay day
  avgDailyDemand: number;
  demandStdDev: number;
  contractSellPriceQar: number;
  targetMarginPct: number;
  coldStorageCostPerUnitDayQar: number;
  liquidationRecoveryPct: number; // 0.0 to 1.0
  liquidationDailyCapRatio: number; // Max daily liq clearance as fraction of avgDailyDemand (default 0.40)
  stockoutPenaltyPerUnitQar: number; // Hypermarket OTIF (5-15%) / HoReCa SLA penalty
  disposalCostPerUnitQar: number;
}

export interface TradeCorridor {
  corridorId: string;
  name: string;
  originCountry: string;
  transportMode: TransportMode;
  entryHub: EntryHub;
  baseLeadTimeDays: number;
  leadTimeStdDays: number;
  preShipAgeDays: number;
  baseThermalDecayRate: number; // Excess physical decay over calendar time (0.0 = ideal cold chain)
  baseFreightPerUnitQar: number;
  baseInsurancePerUnitQar: number;
}

export interface SkuCorridorRoute {
  skuId: string;
  corridorId: string;
  isPrimary: boolean;
  fobUnitCostQar: number;
  customsDutyPct: number; // 0.00 GCC/exempt, 0.05 standard, 0.15 seasonal produce, 0.18 chilled poultry
  unitType: OrderUnitType;
  unitsPerOrderIncrement: number;
  watheqRegistered: boolean;
  alNadeebHsAligned: boolean;
  halalOriginApproved: boolean; // Mandatory gate when sku.requiresHalalApproval === true
}

export interface InventoryBatch {
  batchId: string;
  skuId: string;
  qtyOnHand: number;
  receivedDate: string; // YYYY-MM-DD
  expiryDate: string; // YYYY-MM-DD (> receivedDate)
  unitLandedCostQar: number;
}

export interface InboundOrder {
  orderId: string;
  skuId: string;
  corridorId: string;
  orderIncrements: number; // Integer >= 1
  qtyOrdered: number;
  etd: string; // YYYY-MM-DD
  baseEta: string; // YYYY-MM-DD
  status: InboundOrderStatus;
}

export interface ShockScenario {
  scenarioId: string;
  name: string;
  description: string;
  // v3.1 Patch 1: Mode + Hub matching ensures custom CSVs react to presets automatically
  affectedTransportModes: TransportMode[];
  affectedEntryHubs?: EntryHub[];
  affectedCorridorIds?: string[]; // Optional override
  delayDaysMean: number; // >= 0
  delayDaysStd: number; // >= 0
  freightSurchargePct: number; // e.g., 0.45 for +45%
  insuranceSurchargePct: number;
  demurragePerUnitDayQar: number;
  extraThermalDecayRate: number; // Additive excess decay (0.0 at baseline)
  demandMultiplier: number; // 1.0 baseline; 1.6-2.2 for Ramadan 2027 surge
  dsoDragDays: number;
}

export interface ShockOverrides {
  delayDaysMean?: number;
  delayDaysStd?: number;
  freightSurchargePct?: number;
  insuranceSurchargePct?: number;
  demurragePerUnitDayQar?: number;
  extraThermalDecayRate?: number;
  demandMultiplier?: number;
  dsoDragDays?: number;
}

export interface PortfolioDataset {
  schemaVersion: 2;
  datasetMode: 'sandbox' | 'custom_csv';
  anchorDate: string; // YYYY-MM-DD (Qatar AST, UTC+3)
  skus: SKU[];
  corridors: TradeCorridor[];
  routes: SkuCorridorRoute[];
  inventory: InventoryBatch[];
  inboundOrders: InboundOrder[];
}

export interface DailyTrajectoryPoint {
  day: number; // 1..30
  primaryP10: number;
  primaryP50: number;
  primaryP90: number;
  liquidationP50: number;
  stockoutProb: number;
}

export interface SkuSimulationResult {
  skuId: string;
  seed: number;
  portRejectionProb: number; // Probability of binary port cliff (rsl_cliff)
  avgCullPct: number; // Average unloading cull fraction (transit_cull_pct)
  primaryBuyerBreachProb: number;
  stockoutProb30d: number;
  expectedPrimarySoldUnits: number;
  expectedLiquidatedUnits: number;
  expectedExpiredUnits: number;
  expectedPortRejectedUnits: number;
  delayedPastWindowUnits: number; // v3.1 Patch 2: cleared units arriving > Day 30
  expectedUnfulfilledUnits: number;
  baselineLandedCostQar: number;
  shockedLandedCostQar: number;
  costVariancePerUnitQar: number;
  baselineRevenue30dQar: number;
  expectedNetRevenue30dQar: number;
  expectedMatchedCogs30dQar: number;
  expectedOpsLoss30dQar: number;
  expectedStockoutPenalty30dQar: number;
  expectedLostGrossMargin30dQar: number;
  expectedNetProfit30dQar: number;
  baselineNetProfit30dQar: number;
  marginErosionQar: number;
  realizedMarginPct: number;
  effectiveMarginPct: number;
  pipelineCashDeltaQar: number;
  workingCapitalDelta30dQar: number;
  liquidityDragQar: number;
  lotCostSpreadQar: number;
  feasibleSafetyStockUnits: number;
  unviableCorridor: boolean;
  severity: SeverityLevel;
  complianceFlags: RouteComplianceFlag[];
  dailyTrajectory: DailyTrajectoryPoint[];
}

export interface PortfolioSimulationSummary {
  scenarioId: string;
  anchorDate: string;
  executionMs: number;
  totalMarginErosionQar: number;
  totalPortAndExpiryLossQar: number;
  totalStockoutPenaltyQar: number;
  totalWorkingCapitalDelta30dQar: number;
  totalPipelineCashDeltaQar: number;
  totalLiquidityDragQar: number;
  criticalSkuCount: number;
  warningSkuCount: number;
  unviableCorridorCount: number;
  skuResults: SkuSimulationResult[];
}

export interface DiscreteRoutePlan {
  skuId: string;
  primaryCorridorId: string;
  backupCorridorId: string | null;
  primaryIncrementsCut: number;
  backupIncrementsAdded: number;
  immediateExecutable: boolean;
  complianceBlockers: RouteComplianceFlag[];
  baselineNetProfit30dQar: number;
  optimizedNetProfit30dQar: number;
  netProfitGain30dQar: number;
  blockedCandidateGainQar: number;
  portRejectionProbAfter: number;
  summaryLabel: string;
}

export interface PersistedAppEnvelope {
  schemaVersion: 2;
  updatedAt: string;
  dataset: PortfolioDataset;
  activeScenarioId: string;
  shockOverrides: ShockOverrides;
}
