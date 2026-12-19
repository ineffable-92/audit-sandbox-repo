// src/engine/optimizer.ts

import { addCalendarDays, diffCalendarDays } from '../domain/calendar';
import type {
  DiscreteRoutePlan,
  InboundOrder,
  PortfolioDataset,
  ShockOverrides,
  ShockScenario,
} from '../domain/types';
import {
  buildCorridorDelayMatrix,
  DEFAULT_NUM_PATHS,
  evaluateRouteCompliance,
  resolveShockParams,
  simulateSingleSkuDetailed,
} from './simulator';

/**
 * Evaluates discrete container/pallet swaps strictly on Horizon 2 (`planned`) orders.
 * Never mutates `in_transit` or `rerouted` (Horizon 1) shipments.
 */
export function optimizeSkuRoutes(
  skuId: string,
  dataset: PortfolioDataset,
  scenario: ShockScenario,
  overrides?: ShockOverrides,
  numPaths: number = DEFAULT_NUM_PATHS,
  masterSeed: number = 20261220
): DiscreteRoutePlan {
  const sku = dataset.skus.find((s) => s.skuId === skuId);
  if (!sku) throw new Error(`Unknown SKU: ${skuId}`);

  const primaryRoute = dataset.routes.find(
    (r) => r.skuId === skuId && r.isPrimary
  );
  if (!primaryRoute) throw new Error(`No primary route for SKU: ${skuId}`);

  const backupRoutes = dataset.routes.filter(
    (r) => r.skuId === skuId && !r.isPrimary
  );

  const shock = resolveShockParams(scenario, overrides);
  const corridorDelays = buildCorridorDelayMatrix(
    dataset.corridors,
    scenario,
    shock,
    numPaths,
    masterSeed
  );

  const baselineSim = simulateSingleSkuDetailed(
    sku,
    dataset,
    scenario,
    overrides,
    corridorDelays,
    numPaths,
    masterSeed
  ).result;

  if (backupRoutes.length === 0) {
    return {
      skuId,
      primaryCorridorId: primaryRoute.corridorId,
      backupCorridorId: null,
      primaryIncrementsCut: 0,
      backupIncrementsAdded: 0,
      immediateExecutable: false,
      complianceBlockers: ['SINGLE_SOURCE_EXPOSED'],
      baselineNetProfit30dQar: baselineSim.expectedNetProfit30dQar,
      optimizedNetProfit30dQar: baselineSim.expectedNetProfit30dQar,
      netProfitGain30dQar: 0,
      blockedCandidateGainQar: 0,
      portRejectionProbAfter: baselineSim.portRejectionProb,
      summaryLabel: 'Single-source exposed — no alternate origin configured.',
    };
  }

  const plannedPrimaryOrders = dataset.inboundOrders.filter(
    (o) =>
      o.skuId === skuId &&
      o.corridorId === primaryRoute.corridorId &&
      o.status === 'planned'
  );
  const totalPlannedIncrements = plannedPrimaryOrders.reduce(
    (sum, o) => sum + o.orderIncrements,
    0
  );
  const maxCut = Math.min(2, totalPlannedIncrements);

  let bestPlan: DiscreteRoutePlan = {
    skuId,
    primaryCorridorId: primaryRoute.corridorId,
    backupCorridorId: backupRoutes[0].corridorId,
    primaryIncrementsCut: 0,
    backupIncrementsAdded: 0,
    immediateExecutable: false,
    complianceBlockers: evaluateRouteCompliance(sku, backupRoutes[0]),
    baselineNetProfit30dQar: baselineSim.expectedNetProfit30dQar,
    optimizedNetProfit30dQar: baselineSim.expectedNetProfit30dQar,
    netProfitGain30dQar: 0,
    blockedCandidateGainQar: 0,
    portRejectionProbAfter: baselineSim.portRejectionProb,
    summaryLabel: 'Hold current planned schedule (no profitable discrete swap).',
  };

  for (const backup of backupRoutes) {
    const backupCorridor = dataset.corridors.find(
      (c) => c.corridorId === backup.corridorId
    );
    if (!backupCorridor) continue;

    const blockers = evaluateRouteCompliance(sku, backup);

    for (let cut = 0; cut <= maxCut; cut++) {
      for (let add = 0; add <= 4; add++) {
        if (cut === 0 && add === 0) continue;
        if (plannedPrimaryOrders.length === 0 && cut > 0) continue;

        let remainingCut = cut;
        const mutatedOrders: InboundOrder[] = [];

        for (const order of dataset.inboundOrders) {
          if (order.skuId !== skuId) {
            mutatedOrders.push(order);
            continue;
          }
          if (
            order.status !== 'planned' ||
            order.corridorId !== primaryRoute.corridorId ||
            remainingCut <= 0
          ) {
            mutatedOrders.push(order);
            continue;
          }
          const reduceBy = Math.min(order.orderIncrements, remainingCut);
          remainingCut -= reduceBy;
          const newIncrements = order.orderIncrements - reduceBy;
          if (newIncrements > 0) {
            mutatedOrders.push({
              ...order,
              orderIncrements: newIncrements,
              qtyOrdered: Math.max(0, order.qtyOrdered * (order.orderIncrements > 0 ? newIncrements / order.orderIncrements : 0)),
            });
          }
        }

        if (add > 0) {
          const etdDate = addCalendarDays(dataset.anchorDate, 2);
          const etaDate = addCalendarDays(
            etdDate, Math.max(1, backupCorridor.baseLeadTimeDays)
          );
          if (diffCalendarDays(dataset.anchorDate, etaDate) <= 30) {
            mutatedOrders.push({
              orderId: `OPT-${skuId}-${backup.corridorId}-c${cut}-a${add}`,
              skuId,
              corridorId: backup.corridorId,
              orderIncrements: add,
              qtyOrdered: add * backup.unitsPerOrderIncrement,
              etd: etdDate,
              baseEta: etaDate,
              status: 'planned',
            });
          }
        }

        const candidateDataset: PortfolioDataset = {
          ...dataset,
          inboundOrders: mutatedOrders,
        };

        const sim = simulateSingleSkuDetailed(
          sku,
          candidateDataset,
          scenario,
          overrides,
          corridorDelays,
          numPaths,
          masterSeed
        ).result;

        const gain = sim.expectedNetProfit30dQar - baselineSim.expectedNetProfit30dQar;

        const isBetter =
          gain > bestPlan.netProfitGain30dQar + 1e-6 ||
          (Math.abs(gain - bestPlan.netProfitGain30dQar) <= 1e-6 &&
            blockers.length === 0 &&
            !bestPlan.immediateExecutable &&
            gain > 0);

        if (blockers.length > 0) {
          continue;
        }
        if (isBetter && gain > 0) {
          const isExecutable = blockers.length === 0;
          const unitLabel = backup.unitType.replace(/_/g, ' ');
          const actionText =
            cut > 0 && add > 0
              ? `Cut ${cut} primary increment(s), add ${add} ${unitLabel}(s) via ${backupCorridor.originCountry}`
              : add > 0
              ? `Add ${add} ${unitLabel}(s) via ${backupCorridor.originCountry}`
              : `Cut ${cut} unviable planned primary increment(s)`;

          bestPlan = {
            skuId,
            primaryCorridorId: primaryRoute.corridorId,
            backupCorridorId: backup.corridorId,
            primaryIncrementsCut: cut,
            backupIncrementsAdded: add,
            immediateExecutable: isExecutable,
            complianceBlockers: blockers,
            baselineNetProfit30dQar: baselineSim.expectedNetProfit30dQar,
            optimizedNetProfit30dQar: sim.expectedNetProfit30dQar,
            netProfitGain30dQar: gain,
            blockedCandidateGainQar: 0,
            portRejectionProbAfter: sim.portRejectionProb,
            summaryLabel: isExecutable
              ? `${actionText} (+QAR ${Math.round(gain).toLocaleString()}/30d)`
              : `[PRE-REG NEEDED] ${actionText} (unlocks +QAR ${Math.round(gain).toLocaleString()}/30d)`,
          };
        }
      }
    }
  }

  return bestPlan;
}
