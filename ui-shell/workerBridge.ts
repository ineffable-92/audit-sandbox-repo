import type {
  PortfolioDataset,
  PortfolioSimulationSummary,
  ShockOverrides,
  ShockScenario,
} from '../src/domain/types';
import { simulatePortfolio } from '../src/engine/simulator';
import { optimizeSkuRoutes } from '../src/engine/optimizer';

export interface AuditRunRequest {
  requestId: number;
  dataset: PortfolioDataset;
  scenario: ShockScenario;
  overrides?: ShockOverrides;
  numPaths?: number;
}

export interface AuditRunResponse {
  requestId: number;
  summary: PortfolioSimulationSummary;
  plans: ReturnType<typeof optimizeSkuRoutes>[];
}

export function runReadOnlyAudit(req: AuditRunRequest): AuditRunResponse {
  const summary = simulatePortfolio(
    req.dataset,
    req.scenario,
    req.overrides,
    req.numPaths ?? 500
  );
  const plans = req.dataset.skus.map((s) =>
    optimizeSkuRoutes(s.skuId, req.dataset, req.scenario, req.overrides, req.numPaths ?? 500)
  );
  return { requestId: req.requestId, summary, plans };
}
