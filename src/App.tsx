import React, { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  Filter,
  GitBranch,
  RotateCcw,
  ShieldAlert,
  Sliders,
  Upload,
  XCircle,
} from 'lucide-react';
import {
  DEFAULT_THRESHOLDS,
  exportSampleCsv,
  generateSyntheticTransactions,
  parseTransactionsCsv,
  runAmlScreening,
  type AlertStatus,
  type AlertTypology,
  type AmlAlert,
  type RuleThresholds,
  type ScenarioPreset,
  type Transaction,
} from './engine/amlEngine';
import { TransactionGraphCanvas } from './components/TransactionGraphCanvas';

const TYPOLOGY_BADGE: Record<AlertTypology, string> = {
  STRUCTURING: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  VELOCITY: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
  CYCLE: 'bg-red-500/15 text-red-300 border-red-500/30',
  MULE_HUB: 'bg-purple-500/15 text-purple-300 border-purple-500/30',
};

const SEVERITY_BADGE: Record<AmlAlert['severity'], string> = {
  CRITICAL: 'bg-red-500/20 text-red-300 border-red-500/40',
  HIGH: 'bg-amber-500/20 text-amber-300 border-amber-500/40',
  MEDIUM: 'bg-yellow-500/20 text-yellow-300 border-yellow-500/40',
  LOW: 'bg-slate-700/60 text-slate-300 border-slate-600',
};

function downloadTextFile(filename: string, content: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function App() {
  const [preset, setPreset] = useState<ScenarioPreset>('MIXED_TYPOLOGIES');
  const [transactions, setTransactions] = useState<Transaction[]>(() =>
    generateSyntheticTransactions('MIXED_TYPOLOGIES')
  );
  const [csvErrors, setCsvErrors] = useState<string[]>([]);
  const [dataSourceLabel, setDataSourceLabel] = useState<string>('Synthetic: Mixed Typologies');

  const [thresholds, setThresholds] = useState<RuleThresholds>(DEFAULT_THRESHOLDS);
  const [rightTab, setRightTab] = useState<'alerts' | 'rules'>('alerts');
  const [typologyFilter, setTypologyFilter] = useState<'ALL' | AlertTypology>('ALL');
  const [statusFilter, setStatusFilter] = useState<'ALL' | AlertStatus>('ALL');
  const [alertStatuses, setAlertStatuses] = useState<Record<string, AlertStatus>>({});

  const [selectedAlertId, setSelectedAlertId] = useState<string | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [layoutMode, setLayoutMode] = useState<'force' | 'radial'>('force');

  const fileInputRef = useRef<HTMLInputElement>(null);

  const screening = useMemo(
    () => runAmlScreening(transactions, thresholds),
    [transactions, thresholds]
  );

  const selectedAlert = useMemo(
    () => screening.alerts.find((a) => a.id === selectedAlertId) ?? null,
    [screening.alerts, selectedAlertId]
  );

  const selectedNode = useMemo(
    () => screening.nodes.find((n) => n.id === selectedNodeId) ?? null,
    [screening.nodes, selectedNodeId]
  );

  const filteredAlerts = useMemo(() => {
    return screening.alerts.filter((alert) => {
      const status = alertStatuses[alert.id] ?? 'OPEN';
      if (typologyFilter !== 'ALL' && alert.typology !== typologyFilter) return false;
      if (statusFilter !== 'ALL' && status !== statusFilter) return false;
      return true;
    });
  }, [screening.alerts, alertStatuses, typologyFilter, statusFilter]);

  const handlePresetChange = (nextPreset: ScenarioPreset) => {
    setPreset(nextPreset);
    setTransactions(generateSyntheticTransactions(nextPreset));
    setCsvErrors([]);
    setAlertStatuses({});
    setSelectedAlertId(null);
    setSelectedNodeId(null);
    const labelMap: Record<ScenarioPreset, string> = {
      MIXED_TYPOLOGIES: 'Synthetic: Mixed Typologies',
      STRUCTURING_RING: 'Synthetic: Structuring Ring',
      CIRCULAR_LAYERING: 'Synthetic: Circular Layering',
      MULE_NETWORK: 'Synthetic: Mule Hub Network',
    };
    setDataSourceLabel(labelMap[nextPreset]);
  };

  const handleCsvUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const text = typeof reader.result === 'string' ? reader.result : '';
      const parsed = parseTransactionsCsv(text);
      setCsvErrors(parsed.errors);
      if (parsed.transactions.length > 0) {
        setTransactions(parsed.transactions);
        setAlertStatuses({});
        setSelectedAlertId(null);
        setSelectedNodeId(null);
        setDataSourceLabel(`CSV: ${file.name}`);
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const handleExportJson = () => {
    const payload = {
      exportedAt: new Date().toISOString(),
      dataSource: dataSourceLabel,
      thresholds,
      stats: screening.stats,
      alerts: screening.alerts.map((a) => ({
        ...a,
        triageStatus: alertStatuses[a.id] ?? 'OPEN',
      })),
    };
    downloadTextFile(
      'aml-screening-report.json',
      JSON.stringify(payload, null, 2),
      'application/json'
    );
  };

  const handleExportAlertsCsv = () => {
    const header =
      'alert_id,typology,severity,risk_score,triage_status,total_volume,accounts,summary';
    const rows = screening.alerts.map((a) => {
      const status = alertStatuses[a.id] ?? 'OPEN';
      const accs = a.accounts.join(';');
      const safeSummary = `"${a.summary.replace(/"/g, '""')}"`;
      return `${a.id},${a.typology},${a.severity},${a.riskScore},${status},${a.totalVolume.toFixed(2)},${accs},${safeSummary}`;
    });
    downloadTextFile('aml-alerts-triage.csv', [header, ...rows].join('\n'), 'text/csv');
  };

  const setAlertTriage = (alertId: string, status: AlertStatus) => {
    setAlertStatuses((prev) => ({ ...prev, [alertId]: status }));
  };

  const updateThreshold = <K extends keyof RuleThresholds>(
    key: K,
    value: RuleThresholds[K]
  ) => {
    setThresholds((prev) => ({ ...prev, [key]: value }));
  };

  return (
    <div className="min-h-screen bg-[#090d16] text-slate-100 flex flex-col">
      {/* Header */}
      <header className="border-b border-slate-800/90 bg-[#0c1220] px-5 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-lg bg-red-500/15 border border-red-500/30 flex items-center justify-center text-red-400">
            <ShieldAlert className="w-5 h-5" aria-hidden="true" />
          </div>
          <div>
            <h1 className="text-base font-semibold tracking-tight text-slate-100">
              AML &amp; Fraud Graph Screening Engine
            </h1>
            <p className="text-xs text-slate-400">
              Deterministic Rule Evaluator · DFS Cycle Detection ·{' '}
              <span className="text-slate-300 font-medium">{dataSourceLabel}</span>
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Synthetic scenario preset"
            value={preset}
            onChange={(e) => handlePresetChange(e.target.value as ScenarioPreset)}
            className="bg-slate-900 border border-slate-700 text-slate-200 text-xs rounded-lg px-3 py-1.5 focus:outline-none focus:ring-2 focus:ring-blue-500"
          >
            <option value="MIXED_TYPOLOGIES">Scenario: Mixed AML Typologies</option>
            <option value="STRUCTURING_RING">Scenario: Structuring &amp; Smurfing</option>
            <option value="CIRCULAR_LAYERING">Scenario: Circular Layering</option>
            <option value="MULE_NETWORK">Scenario: Mule Hub &amp; Velocity</option>
          </select>

          <input
            ref={fileInputRef}
            type="file"
            accept=".csv,text/csv"
            onChange={handleCsvUpload}
            className="hidden"
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-medium text-slate-200 transition-colors"
          >
            <Upload className="w-3.5 h-3.5" aria-hidden="true" />
            Upload CSV
          </button>

          <button
            type="button"
            onClick={() =>
              downloadTextFile(
                'sample-aml-transactions.csv',
                exportSampleCsv(transactions),
                'text/csv'
              )
            }
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs font-medium text-slate-300 transition-colors"
          >
            <FileSpreadsheet className="w-3.5 h-3.5" aria-hidden="true" />
            Sample CSV
          </button>

          <button
            type="button"
            onClick={handleExportAlertsCsv}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs font-medium text-slate-300 transition-colors"
          >
            <Download className="w-3.5 h-3.5" aria-hidden="true" />
            Export CSV
          </button>

          <button
            type="button"
            onClick={handleExportJson}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-xs font-medium text-white transition-colors"
          >
            <Download className="w-3.5 h-3.5" aria-hidden="true" />
            Export JSON
          </button>
        </div>
      </header>

      {csvErrors.length > 0 && (
        <div className="mx-5 mt-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-2 text-xs text-amber-200 flex items-center justify-between">
          <span>CSV Notice: {csvErrors[0]}</span>
          <button
            type="button"
            onClick={() => setCsvErrors([])}
            className="text-amber-300 hover:text-white underline ml-4"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* KPI Strip */}
      <section className="px-5 py-3 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        <div className="bg-[#0e1525] border border-slate-800/90 rounded-xl px-3.5 py-2.5">
          <div className="text-[11px] text-slate-400">Screened Txns</div>
          <div className="text-lg font-semibold tabular-nums text-slate-100 mt-0.5">
            {screening.stats.totalTxns.toLocaleString()}
          </div>
        </div>
        <div className="bg-[#0e1525] border border-slate-800/90 rounded-xl px-3.5 py-2.5">
          <div className="text-[11px] text-slate-400">Total Volume</div>
          <div className="text-lg font-semibold tabular-nums text-slate-100 mt-0.5">
            ${Math.round(screening.stats.totalVolume).toLocaleString()}
          </div>
        </div>
        <div className="bg-[#0e1525] border border-slate-800/90 rounded-xl px-3.5 py-2.5">
          <div className="text-[11px] text-slate-400">Flagged Entities</div>
          <div className="text-lg font-semibold tabular-nums text-amber-400 mt-0.5">
            {screening.stats.flaggedAccounts}{' '}
            <span className="text-xs font-normal text-slate-500">
              / {screening.stats.uniqueAccounts}
            </span>
          </div>
        </div>
        <div className="bg-[#0e1525] border border-slate-800/90 rounded-xl px-3.5 py-2.5">
          <div className="text-[11px] text-slate-400">Critical Alerts</div>
          <div className="text-lg font-semibold tabular-nums text-red-400 mt-0.5">
            {screening.stats.criticalAlerts}
          </div>
        </div>
        <div className="bg-[#0e1525] border border-slate-800/90 rounded-xl px-3.5 py-2.5">
          <div className="text-[11px] text-slate-400">DFS Cycles</div>
          <div className="text-lg font-semibold tabular-nums text-red-300 mt-0.5">
            {screening.stats.cyclesDetected}
          </div>
        </div>
        <div className="bg-[#0e1525] border border-slate-800/90 rounded-xl px-3.5 py-2.5">
          <div className="text-[11px] text-slate-400">Mule Hubs</div>
          <div className="text-lg font-semibold tabular-nums text-purple-300 mt-0.5">
            {screening.stats.muleHubsDetected}
          </div>
        </div>
      </section>

      {/* Main Workspace */}
      <main className="flex-1 px-5 pb-5 grid grid-cols-1 xl:grid-cols-12 gap-4 min-h-0">
        {/* Left: Interactive Canvas + Selected Inspector */}
        <div className="xl:col-span-7 flex flex-col gap-3 min-h-[540px]">
          <div className="flex-1 min-h-[440px]">
            <TransactionGraphCanvas
              nodes={screening.nodes}
              edges={screening.edges}
              selectedAlert={selectedAlert}
              selectedNodeId={selectedNodeId}
              onSelectNode={(id) => setSelectedNodeId(id)}
              layoutMode={layoutMode}
              onChangeLayoutMode={setLayoutMode}
            />
          </div>

          {/* Bottom Inspector Bar: Selected Alert Breakdown or Selected Node Profile */}
          <div className="bg-[#0e1525] border border-slate-800 rounded-xl p-4">
            {selectedAlert ? (
              <div>
                <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                  <div className="flex items-center gap-2">
                    <span
                      className={`px-2 py-0.5 rounded border text-[11px] font-semibold ${TYPOLOGY_BADGE[selectedAlert.typology]}`}
                    >
                      {selectedAlert.typology}
                    </span>
                    <h2 className="text-sm font-semibold text-slate-100">
                      {selectedAlert.title}
                    </h2>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-slate-400 tabular-nums">
                      Risk Score:{' '}
                      <strong className="text-slate-100">{selectedAlert.riskScore}/100</strong>
                    </span>
                    <button
                      type="button"
                      onClick={() => setSelectedAlertId(null)}
                      className="text-xs text-slate-400 hover:text-slate-200 underline"
                    >
                      Clear Focus
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                  {selectedAlert.breakdown.map((item, idx) => (
                    <div
                      key={idx}
                      className="bg-slate-900/80 border border-slate-800 rounded-lg p-2.5"
                    >
                      <div className="flex items-center justify-between text-xs font-medium text-slate-200">
                        <span>{item.rule}</span>
                        <span className="tabular-nums text-amber-300 font-semibold">
                          +{item.points} pts
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-400 mt-1">{item.detail}</p>
                    </div>
                  ))}
                </div>
              </div>
            ) : selectedNode ? (
              <div>
                <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                  <div className="flex items-center gap-2">
                    <GitBranch className="w-4 h-4 text-blue-400" aria-hidden="true" />
                    <h2 className="text-sm font-semibold text-slate-100">
                      Entity Profile: {selectedNode.id}
                    </h2>
                  </div>
                  <span className="text-xs tabular-nums text-slate-300">
                    Composite Risk: <strong>{selectedNode.riskScore}/100</strong>
                  </span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs tabular-nums">
                  <div className="bg-slate-900/70 rounded-lg p-2.5 border border-slate-800">
                    <div className="text-slate-400">Total Inflow</div>
                    <div className="text-slate-100 font-semibold mt-0.5">
                      ${Math.round(selectedNode.totalIn).toLocaleString()}
                    </div>
                  </div>
                  <div className="bg-slate-900/70 rounded-lg p-2.5 border border-slate-800">
                    <div className="text-slate-400">Total Outflow</div>
                    <div className="text-slate-100 font-semibold mt-0.5">
                      ${Math.round(selectedNode.totalOut).toLocaleString()}
                    </div>
                  </div>
                  <div className="bg-slate-900/70 rounded-lg p-2.5 border border-slate-800">
                    <div className="text-slate-400">Fan-In / Fan-Out</div>
                    <div className="text-slate-100 font-semibold mt-0.5">
                      {selectedNode.inDegree} in / {selectedNode.outDegree} out
                    </div>
                  </div>
                  <div className="bg-slate-900/70 rounded-lg p-2.5 border border-slate-800">
                    <div className="text-slate-400">Transactions</div>
                    <div className="text-slate-100 font-semibold mt-0.5">
                      {selectedNode.txCount}
                    </div>
                  </div>
                </div>
              </div>
            ) : (
              <div className="text-xs text-slate-400 flex items-center justify-between">
                <span>
                  Click any alert in the triage queue to isolate its subgraph &amp; inspect the
                  deterministic risk breakdown, or click any node on the canvas.
                </span>
                <span className="text-slate-500 hidden sm:inline">
                  Scroll to zoom · Drag nodes or canvas
                </span>
              </div>
            )}
          </div>
        </div>

        {/* Right: Alert Triage Queue & Configurable Rule Thresholds */}
        <div className="xl:col-span-5 bg-[#0e1525] border border-slate-800 rounded-xl flex flex-col overflow-hidden max-h-[760px]">
          {/* Panel Tabs */}
          <div className="flex border-b border-slate-800 bg-[#0b101d]">
            <button
              type="button"
              onClick={() => setRightTab('alerts')}
              className={`flex-1 flex items-center justify-center gap-2 py-3 text-xs font-semibold border-b-2 transition-colors ${
                rightTab === 'alerts'
                  ? 'border-blue-500 text-slate-100 bg-[#0e1525]'
                  : 'border-transparent text-slate-400 hover:text-slate-200'
              }`}
            >
              <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />
              Alert Triage Queue ({filteredAlerts.length})
            </button>
            <button
              type="button"
              onClick={() => setRightTab('rules')}
              className={`flex-1 flex items-center justify-center gap-2 py-3 text-xs font-semibold border-b-2 transition-colors ${
                rightTab === 'rules'
                  ? 'border-blue-500 text-slate-100 bg-[#0e1525]'
                  : 'border-transparent text-slate-400 hover:text-slate-200'
              }`}
            >
              <Sliders className="w-3.5 h-3.5" aria-hidden="true" />
              Rule Thresholds
            </button>
          </div>

          {rightTab === 'alerts' ? (
            <div className="flex-1 flex flex-col min-h-0">
              {/* Filter Bar */}
              <div className="p-3 border-b border-slate-800/80 flex flex-wrap items-center gap-2 bg-[#0c1220]">
                <Filter className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
                <select
                  aria-label="Filter by typology"
                  value={typologyFilter}
                  onChange={(e) =>
                    setTypologyFilter(e.target.value as 'ALL' | AlertTypology)
                  }
                  className="bg-slate-900 border border-slate-700 rounded-md px-2 py-1 text-xs text-slate-200"
                >
                  <option value="ALL">All Typologies</option>
                  <option value="STRUCTURING">Structuring / Smurfing</option>
                  <option value="CYCLE">Circular Cycles</option>
                  <option value="MULE_HUB">Mule Hubs</option>
                  <option value="VELOCITY">Velocity Spikes</option>
                </select>

                <select
                  aria-label="Filter by triage status"
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value as 'ALL' | AlertStatus)}
                  className="bg-slate-900 border border-slate-700 rounded-md px-2 py-1 text-xs text-slate-200"
                >
                  <option value="ALL">All Statuses</option>
                  <option value="OPEN">Open</option>
                  <option value="ESCALATED">Escalated (SAR)</option>
                  <option value="DISMISSED">Dismissed</option>
                </select>
              </div>

              {/* Alert List */}
              <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
                {filteredAlerts.length === 0 ? (
                  <div className="text-center py-12 text-xs text-slate-400">
                    No alerts match the current rule thresholds and filters.
                  </div>
                ) : (
                  filteredAlerts.map((alert) => {
                    const status = alertStatuses[alert.id] ?? 'OPEN';
                    const isSelected = selectedAlertId === alert.id;

                    return (
                      <div
                        key={alert.id}
                        onClick={() => {
                          setSelectedAlertId(isSelected ? null : alert.id);
                          setSelectedNodeId(alert.accounts[0] ?? null);
                        }}
                        className={`rounded-xl border p-3 cursor-pointer transition-colors ${
                          isSelected
                            ? 'bg-blue-950/35 border-blue-500/70'
                            : 'bg-slate-900/60 border-slate-800 hover:border-slate-700'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-[11px] font-mono text-slate-400">
                              {alert.id}
                            </span>
                            <span
                              className={`px-1.5 py-0.5 rounded border text-[10px] font-semibold ${TYPOLOGY_BADGE[alert.typology]}`}
                            >
                              {alert.typology}
                            </span>
                            <span
                              className={`px-1.5 py-0.5 rounded border text-[10px] font-semibold ${SEVERITY_BADGE[alert.severity]}`}
                            >
                              {alert.severity}
                            </span>
                          </div>
                          <div className="text-right shrink-0">
                            <span className="text-xs font-bold tabular-nums text-slate-100">
                              {alert.riskScore}
                            </span>
                            <span className="text-[10px] text-slate-500"> / 100</span>
                          </div>
                        </div>

                        <h3 className="text-xs font-semibold text-slate-100 mt-1.5">
                          {alert.title}
                        </h3>
                        <p className="text-[11px] text-slate-400 mt-1 leading-relaxed">
                          {alert.summary}
                        </p>

                        <div className="mt-2.5 pt-2 border-t border-slate-800/80 flex items-center justify-between gap-2">
                          <span className="text-[11px] tabular-nums text-slate-400">
                            Vol: ${Math.round(alert.totalVolume).toLocaleString()} ·{' '}
                            {alert.transactionIds.length} txns
                          </span>

                          <div
                            className="flex items-center gap-1.5"
                            onClick={(e) => e.stopPropagation()}
                          >
                            {status !== 'ESCALATED' ? (
                              <button
                                type="button"
                                onClick={() => setAlertTriage(alert.id, 'ESCALATED')}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded bg-red-500/15 hover:bg-red-500/25 text-red-300 text-[10px] font-medium transition-colors"
                              >
                                <CheckCircle2 className="w-3 h-3" aria-hidden="true" />
                                Escalate SAR
                              </button>
                            ) : (
                              <span className="px-2 py-1 rounded bg-red-500/25 text-red-200 text-[10px] font-semibold">
                                SAR Escalated
                              </span>
                            )}

                            {status !== 'DISMISSED' ? (
                              <button
                                type="button"
                                onClick={() => setAlertTriage(alert.id, 'DISMISSED')}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 text-[10px] font-medium transition-colors"
                              >
                                <XCircle className="w-3 h-3" aria-hidden="true" />
                                Dismiss
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setAlertTriage(alert.id, 'OPEN')}
                                className="px-2 py-1 rounded bg-slate-800 text-slate-300 text-[10px]"
                              >
                                Reopen
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          ) : (
            <div className="flex-1 overflow-y-auto p-4 space-y-5">
              <div className="flex items-center justify-between">
                <p className="text-xs text-slate-400">
                  Adjusting thresholds immediately re-screens all transactions deterministically.
                </p>
                <button
                  type="button"
                  onClick={() => setThresholds(DEFAULT_THRESHOLDS)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-slate-800 hover:bg-slate-700 text-xs text-slate-200"
                >
                  <RotateCcw className="w-3 h-3" aria-hidden="true" />
                  Reset
                </button>
              </div>

              {/* Structuring Rules */}
              <div className="space-y-3 bg-slate-900/60 border border-slate-800 rounded-xl p-3.5">
                <h3 className="text-xs font-semibold text-amber-300">
                  Structuring &amp; Smurfing
                </h3>
                <label className="block text-xs">
                  <div className="flex justify-between text-slate-300 mb-1 tabular-nums">
                    <span>CTR Reporting Threshold</span>
                    <span>${thresholds.reportingThreshold.toLocaleString()}</span>
                  </div>
                  <input
                    type="range"
                    min={3000}
                    max={25000}
                    step={500}
                    value={thresholds.reportingThreshold}
                    onChange={(e) =>
                      updateThreshold('reportingThreshold', Number(e.target.value))
                    }
                    className="w-full accent-amber-500"
                  />
                </label>

                <label className="block text-xs">
                  <div className="flex justify-between text-slate-300 mb-1 tabular-nums">
                    <span>Near-Threshold Floor Ratio</span>
                    <span>{Math.round(thresholds.structuringFloorPct * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    min={0.5}
                    max={0.95}
                    step={0.05}
                    value={thresholds.structuringFloorPct}
                    onChange={(e) =>
                      updateThreshold('structuringFloorPct', Number(e.target.value))
                    }
                    className="w-full accent-amber-500"
                  />
                </label>

                <div className="grid grid-cols-2 gap-3">
                  <label className="block text-xs">
                    <span className="text-slate-400 block mb-1">Min Split Txns</span>
                    <input
                      type="number"
                      min={2}
                      max={10}
                      value={thresholds.structuringMinCount}
                      onChange={(e) =>
                        updateThreshold('structuringMinCount', Math.max(2, Number(e.target.value)))
                      }
                      className="w-full bg-slate-950 border border-slate-700 rounded px-2.5 py-1 text-slate-100 tabular-nums"
                    />
                  </label>
                  <label className="block text-xs">
                    <span className="text-slate-400 block mb-1">Window (Hours)</span>
                    <input
                      type="number"
                      min={1}
                      max={168}
                      value={thresholds.structuringWindowHours}
                      onChange={(e) =>
                        updateThreshold(
                          'structuringWindowHours',
                          Math.max(1, Number(e.target.value))
                        )
                      }
                      className="w-full bg-slate-950 border border-slate-700 rounded px-2.5 py-1 text-slate-100 tabular-nums"
                    />
                  </label>
                </div>
              </div>

              {/* Velocity Rules */}
              <div className="space-y-3 bg-slate-900/60 border border-slate-800 rounded-xl p-3.5">
                <h3 className="text-xs font-semibold text-sky-300">Velocity Spikes</h3>
                <div className="grid grid-cols-3 gap-2.5">
                  <label className="block text-xs">
                    <span className="text-slate-400 block mb-1">Max Txns</span>
                    <input
                      type="number"
                      min={2}
                      max={30}
                      value={thresholds.velocityMaxTxns}
                      onChange={(e) =>
                        updateThreshold('velocityMaxTxns', Math.max(2, Number(e.target.value)))
                      }
                      className="w-full bg-slate-950 border border-slate-700 rounded px-2 py-1 text-slate-100 tabular-nums"
                    />
                  </label>
                  <label className="block text-xs">
                    <span className="text-slate-400 block mb-1">Max Vol ($)</span>
                    <input
                      type="number"
                      min={5000}
                      max={250000}
                      step={5000}
                      value={thresholds.velocityMaxVolume}
                      onChange={(e) =>
                        updateThreshold(
                          'velocityMaxVolume',
                          Math.max(1000, Number(e.target.value))
                        )
                      }
                      className="w-full bg-slate-950 border border-slate-700 rounded px-2 py-1 text-slate-100 tabular-nums"
                    />
                  </label>
                  <label className="block text-xs">
                    <span className="text-slate-400 block mb-1">Window (h)</span>
                    <input
                      type="number"
                      min={1}
                      max={72}
                      value={thresholds.velocityWindowHours}
                      onChange={(e) =>
                        updateThreshold(
                          'velocityWindowHours',
                          Math.max(1, Number(e.target.value))
                        )
                      }
                      className="w-full bg-slate-950 border border-slate-700 rounded px-2 py-1 text-slate-100 tabular-nums"
                    />
                  </label>
                </div>
              </div>

              {/* Cycle Detection Rules */}
              <div className="space-y-3 bg-slate-900/60 border border-slate-800 rounded-xl p-3.5">
                <h3 className="text-xs font-semibold text-red-300">
                  Circular Flow (DFS Cycle Detection)
                </h3>
                <div className="grid grid-cols-2 gap-3">
                  <label className="block text-xs">
                    <span className="text-slate-400 block mb-1">Max Cycle Hops</span>
                    <input
                      type="number"
                      min={2}
                      max={8}
                      value={thresholds.cycleMaxLength}
                      onChange={(e) =>
                        updateThreshold('cycleMaxLength', Math.max(2, Number(e.target.value)))
                      }
                      className="w-full bg-slate-950 border border-slate-700 rounded px-2.5 py-1 text-slate-100 tabular-nums"
                    />
                  </label>
                  <label className="block text-xs">
                    <span className="text-slate-400 block mb-1">Min Bottleneck ($)</span>
                    <input
                      type="number"
                      min={500}
                      max={100000}
                      step={500}
                      value={thresholds.cycleMinVolume}
                      onChange={(e) =>
                        updateThreshold('cycleMinVolume', Math.max(100, Number(e.target.value)))
                      }
                      className="w-full bg-slate-950 border border-slate-700 rounded px-2.5 py-1 text-slate-100 tabular-nums"
                    />
                  </label>
                </div>
              </div>

              {/* Mule Hub Rules */}
              <div className="space-y-3 bg-slate-900/60 border border-slate-800 rounded-xl p-3.5">
                <h3 className="text-xs font-semibold text-purple-300">
                  Fan-In / Fan-Out Mule Hubs
                </h3>
                <div className="grid grid-cols-3 gap-2.5">
                  <label className="block text-xs">
                    <span className="text-slate-400 block mb-1">Fan-In Deg</span>
                    <input
                      type="number"
                      min={2}
                      max={20}
                      value={thresholds.muleFanInThreshold}
                      onChange={(e) =>
                        updateThreshold(
                          'muleFanInThreshold',
                          Math.max(2, Number(e.target.value))
                        )
                      }
                      className="w-full bg-slate-950 border border-slate-700 rounded px-2 py-1 text-slate-100 tabular-nums"
                    />
                  </label>
                  <label className="block text-xs">
                    <span className="text-slate-400 block mb-1">Fan-Out Deg</span>
                    <input
                      type="number"
                      min={2}
                      max={20}
                      value={thresholds.muleFanOutThreshold}
                      onChange={(e) =>
                        updateThreshold(
                          'muleFanOutThreshold',
                          Math.max(2, Number(e.target.value))
                        )
                      }
                      className="w-full bg-slate-950 border border-slate-700 rounded px-2 py-1 text-slate-100 tabular-nums"
                    />
                  </label>
                  <label className="block text-xs">
                    <span className="text-slate-400 block mb-1">Pass-Thru %</span>
                    <input
                      type="number"
                      min={10}
                      max={95}
                      step={5}
                      value={Math.round(thresholds.mulePassThroughMinRatio * 100)}
                      onChange={(e) =>
                        updateThreshold(
                          'mulePassThroughMinRatio',
                          Math.min(0.95, Math.max(0.1, Number(e.target.value) / 100))
                        )
                      }
                      className="w-full bg-slate-950 border border-slate-700 rounded px-2 py-1 text-slate-100 tabular-nums"
                    />
                  </label>
                </div>
              </div>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}

export default App;
