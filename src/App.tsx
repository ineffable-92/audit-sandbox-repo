import { useEffect, useRef, useState } from 'react';
import { SANDBOX_DATASET, SEED_SHOCK_PRESETS } from './domain/seed';
import type { PortfolioDataset, ShockOverrides, ShockScenario } from './domain/types';
import type { AuditRunRequest, AuditRunResponse } from '../ui-shell/workerBridge';

type PresetId = 'baseline' | 'compound' | 'zero_stock' | 'day29_slip';

function buildPreset(id: PresetId): {
  dataset: PortfolioDataset;
  scenario: ShockScenario;
  overrides?: ShockOverrides;
} {
  const compound =
    SEED_SHOCK_PRESETS.find((s) => s.scenarioId === 'compound_hormuz_ramadan') ??
    SEED_SHOCK_PRESETS[0];

  const zeroShock: ShockScenario = {
    ...compound,
    scenarioId: 'baseline_ref',
    name: 'Baseline Reference',
    affectedTransportModes: [],
    delayDaysMean: 0,
    delayDaysStd: 0,
    freightSurchargePct: 0,
    insuranceSurchargePct: 0,
    demurragePerUnitDayQar: 0,
    extraThermalDecayRate: 0,
    demandMultiplier: 1,
    dsoDragDays: 0,
  };

  if (id === 'baseline') return { dataset: SANDBOX_DATASET, scenario: zeroShock };
  if (id === 'zero_stock') {
    return {
      dataset: { ...SANDBOX_DATASET, inventory: [], inboundOrders: [] },
      scenario: compound,
    };
  }
  if (id === 'day29_slip') {
    const sku01 = SANDBOX_DATASET.skus.find((s) => s.skuId === 'SKU-01')!;
    const bumpedSku = { ...sku01, totalShelfLifeDays: 365 };
    return {
      dataset: {
        ...SANDBOX_DATASET,
        skus: SANDBOX_DATASET.skus.map((s) => (s.skuId === 'SKU-01' ? bumpedSku : s)),
        inboundOrders: [
          {
            orderId: 'PO-PAST-30',
            skuId: 'SKU-01',
            corridorId: 'COR-SEA-BRA',
            orderIncrements: 1,
            qtyOrdered: 6000,
            etd: '2026-12-01',
            baseEta: '2027-01-18',
            status: 'in_transit',
          },
        ],
      },
      scenario: compound,
    };
  }
  return { dataset: SANDBOX_DATASET, scenario: compound };
}

export function App() {
  const [preset, setPreset] = useState<PresetId>('compound');
  const [delayMean, setDelayMean] = useState<number>(8);
  const [response, setResponse] = useState<AuditRunResponse | null>(null);
  const [running, setRunning] = useState<boolean>(false);

  const workerRef = useRef<Worker | null>(null);
  const latestRequestIdRef = useRef<number>(0);

  useEffect(() => {
    const w = new Worker(new URL('./audit.worker.ts', import.meta.url), {
      type: 'module',
    });
    w.onmessage = (event: MessageEvent<AuditRunResponse>) => {
      if (event.data.requestId !== latestRequestIdRef.current) return;
      setResponse(event.data);
      setRunning(false);
    };
    workerRef.current = w;
    return () => w.terminate();
  }, []);

  useEffect(() => {
    const w = workerRef.current;
    if (!w) return;
    const { dataset, scenario, overrides } = buildPreset(preset);
    const reqId = latestRequestIdRef.current + 1;
    latestRequestIdRef.current = reqId;
    setRunning(true);

    const payload: AuditRunRequest = {
      requestId: reqId,
      dataset,
      scenario,
      overrides: { ...(overrides ?? {}), delayDaysMean: delayMean },
      numPaths: 300,
    };
    w.postMessage(payload);
  }, [preset, delayMean]);

  const sku01 = response?.summary.skuResults.find((r) => r.skuId === 'SKU-01');
  const plan02 = response?.plans.find((p) => p.skuId === 'SKU-02');

  return (
    <main style={{ fontFamily: 'system-ui, sans-serif', maxWidth: 960, margin: '2rem auto', padding: '0 1rem' }}>
      <h1>Deterministic Supply-Chain Audit Sandbox (v3.2)</h1>
      <p style={{ color: '#555' }}>
        Read-only Web Worker wrapper over frozen v3.2 core. Not an ERP; see <code>POSTMORTEM.md</code> for known limitations.
      </p>

      <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginBottom: '1rem' }}>
        {(['baseline', 'compound', 'zero_stock', 'day29_slip'] as PresetId[]).map((id) => (
          <button key={id} onClick={() => setPreset(id)} disabled={preset === id}>
            {id}
          </button>
        ))}
        <label style={{ marginLeft: '1rem' }}>
          Delay Mean: <strong>{delayMean}d</strong>
          <input
            type="range"
            min={0}
            max={20}
            value={delayMean}
            onChange={(e) => setDelayMean(Number(e.target.value))}
          />
        </label>
        <span>{running ? 'Computing…' : `Done (${response?.summary.executionMs ?? 0}ms)`}</span>
      </div>

      {response && (
        <section style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: '0.75rem' }}>
          <div><strong>Critical SKUs:</strong> {response.summary.criticalSkuCount}</div>
          <div><strong>Pipeline Cash Δ:</strong> {Math.round(response.summary.totalPipelineCashDeltaQar).toLocaleString()} QAR</div>
          <div><strong>Signed WC Δ:</strong> {Math.round(response.summary.totalWorkingCapitalDelta30dQar).toLocaleString()} QAR</div>
          <div><strong>SKU-01 Realized Margin:</strong> {((sku01?.realizedMarginPct ?? 0) * 100).toFixed(1)}%</div>
          <div><strong>SKU-01 Delayed &gt;30d:</strong> {Math.round(sku01?.delayedPastWindowUnits ?? 0)}</div>
          <div><strong>SKU-02 Blocked Gain:</strong> {Math.round(plan02?.blockedCandidateGainQar ?? 0).toLocaleString()} QAR</div>
        </section>
      )}
    </main>
  );
}

export default App;
