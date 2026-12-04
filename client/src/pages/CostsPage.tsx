import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  Coins,
  DollarSign,
  Loader2,
  RefreshCw,
  Terminal,
} from 'lucide-react';
import { apiGet, apiPost } from '../lib/api';
import type { BudgetIncident, CostsResponse } from '../types/models';
import RunConsole from '../components/RunConsole';
import { useToast } from '../components/ToastProvider';

function formatUsd(microcents: number) {
  return `$${(microcents / 1_000_000).toFixed(4)}`;
}

export default function CostsPage({ companyId }: { companyId: string }) {
  const toast = useToast();
  const [data, setData] = useState<CostsResponse | null>(null);
  const [incidents, setIncidents] = useState<BudgetIncident[]>([]);
  const [selectedAgentId, setSelectedAgentId] = useState('');
  const [loading, setLoading] = useState(true);
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const [consoleRunId, setConsoleRunId] = useState<string | null>(null);

  const loadCosts = useCallback(async () => {
    try {
      const [costsRes, incRes] = await Promise.all([
        apiGet<CostsResponse>(`/api/companies/${companyId}/costs`),
        apiGet<{ incidents?: BudgetIncident[] }>(
          `/api/companies/${companyId}/budget-incidents`,
        ).catch(() => ({ incidents: [] })),
      ]);
      setData(costsRes);
      setIncidents(incRes.incidents || []);
    } catch (err) {
      toast.error(
        'Failed to load costs',
        err instanceof Error ? err.message : undefined,
      );
    } finally {
      setLoading(false);
    }
  }, [companyId, toast]);

  useEffect(() => {
    setLoading(true);
    void loadCosts();
  }, [loadCosts]);

  const handleResolveIncident = async (incident: BudgetIncident) => {
    setResolvingId(incident._id);
    try {
      const nextCap = Math.max(
        (incident.budgetMonthlyCents || 100) + 200,
        Math.ceil((incident.spentMonthlyMicrocents || 0) / 10000) + 100,
      );
      await apiPost(`/api/budget-incidents/${incident._id}/resolve`, {
        newBudgetMonthlyCents: nextCap,
        resolutionNote: 'Raised monthly cap from Costs Ledger.',
      });
      toast.success(
        'Budget cap raised',
        `New monthly limit: $${(nextCap / 100).toFixed(2)}`,
      );
      await loadCosts();
    } catch (err) {
      toast.error(
        'Unable to raise budget cap',
        err instanceof Error ? err.message : undefined,
      );
    } finally {
      setResolvingId(null);
    }
  };

  const companySpentMicro = data?.spentMonthlyMicrocents ?? 0;
  const companyCapMicro = (data?.budgetMonthlyCents ?? 0) * 10000;
  const companyPct =
    companyCapMicro > 0 ? Math.min(100, (companySpentMicro / companyCapMicro) * 100) : 0;

  const filteredEvents = (data?.events || []).filter(
    (ev) => !selectedAgentId || ev.agentId === selectedAgentId,
  );

  return (
    <div className="h-full overflow-y-auto bg-zinc-950 p-6">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-zinc-100">
            Costs &amp; Microcent Ledger
          </h1>
          <p className="mt-1 text-xs text-zinc-500">
            Monthly spend caps ($1 = 1,000,000 microcents), circuit-breaker incidents, and per-run receipts.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadCosts()}
          className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-xs text-zinc-300 hover:bg-zinc-800"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {/* Company Monthly Budget Card */}
      <div className="mb-6 rounded-xl border border-zinc-800 bg-zinc-900 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <DollarSign className="h-5 w-5 text-emerald-400" />
            <div>
              <p className="text-xs font-medium text-zinc-400">
                Workspace Monthly Spend
              </p>
              <p className="text-lg font-semibold text-zinc-100">
                {formatUsd(companySpentMicro)} / $
                {((data?.budgetMonthlyCents ?? 0) / 100).toFixed(2)}
              </p>
            </div>
          </div>
          <span className="font-mono text-xs text-zinc-400">
            {companySpentMicro.toLocaleString()} microcents ({companyPct.toFixed(1)}%)
          </span>
        </div>
        <div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-zinc-800">
          <div
            className={`h-full transition-all ${
              companyPct >= 100
                ? 'bg-red-500'
                : companyPct >= 80
                  ? 'bg-amber-500'
                  : 'bg-emerald-500'
            }`}
            style={{ width: `${companyPct}%` }}
          />
        </div>
      </div>

      {/* Open Budget Incidents */}
      {incidents.length > 0 && (
        <div className="mb-6 space-y-2">
          {incidents.map((incident) => (
            <div
              key={incident._id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-500/30 bg-red-950/20 px-4 py-3"
            >
              <div className="flex items-center gap-3">
                <AlertTriangle className="h-4 w-4 text-red-400" />
                <div>
                  <p className="text-xs font-semibold text-red-200">
                    Circuit Breaker Open — {incident.agentName || 'Agent'}
                  </p>
                  <p className="text-[11px] text-red-300/80">
                    Reached {formatUsd(incident.spentMonthlyMicrocents)} against $
                    {(incident.budgetMonthlyCents / 100).toFixed(2)} limit
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={resolvingId === incident._id}
                onClick={() => void handleResolveIncident(incident)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-500 disabled:opacity-50"
              >
                {resolvingId === incident._id && (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                )}
                Raise Cap (+$2) &amp; Resume
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Per-Agent Budget Breakdown */}
      <div className="mb-6 grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
        {(data?.byAgent || []).map((agent) => {
          const capMicro = (agent.budgetMonthlyCents || 0) * 10000;
          const pct =
            capMicro > 0 ? Math.min(100, (agent.spentMonthlyMicrocents / capMicro) * 100) : 0;
          const selected = selectedAgentId === agent.agentId;

          return (
            <button
              key={agent.agentId}
              type="button"
              onClick={() =>
                setSelectedAgentId(selected ? '' : agent.agentId)
              }
              className={`rounded-xl border p-4 text-left transition-colors ${
                selected
                  ? 'border-violet-500 bg-violet-950/20'
                  : 'border-zinc-800 bg-zinc-900 hover:border-zinc-700'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Bot className="h-4 w-4 text-violet-400" />
                  <span className="text-sm font-semibold text-zinc-100">
                    {agent.name}
                  </span>
                </div>
                <span
                  className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase ${
                    agent.status === 'budget_stopped'
                      ? 'bg-red-500/20 text-red-300'
                      : pct >= 80
                        ? 'bg-amber-500/20 text-amber-300'
                        : 'bg-zinc-800 text-zinc-400'
                  }`}
                >
                  {agent.status}
                </span>
              </div>
              <p className="mt-1 text-[11px] uppercase tracking-wider text-zinc-500">
                {agent.role}
              </p>
              <div className="mt-3 flex items-baseline justify-between text-xs">
                <span className="font-mono text-zinc-200">
                  {formatUsd(agent.spentMonthlyMicrocents)}
                </span>
                <span className="text-zinc-500">
                  cap ${(agent.budgetMonthlyCents / 100).toFixed(2)} ({pct.toFixed(0)}%)
                </span>
              </div>
              <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-zinc-800">
                <div
                  className={`h-full ${
                    pct >= 100
                      ? 'bg-red-500'
                      : pct >= 80
                        ? 'bg-amber-500'
                        : 'bg-violet-500'
                  }`}
                  style={{ width: `${pct}%` }}
                />
              </div>
            </button>
          );
        })}
      </div>

      {/* Itemized CostEvents Table */}
      <div className="rounded-xl border border-zinc-800 bg-zinc-900">
        <div className="flex items-center justify-between border-b border-zinc-800 px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Coins className="h-4 w-4 text-blue-400" />
            <h2 className="text-sm font-semibold text-zinc-200">
              Itemized Run Cost Receipts ({filteredEvents.length})
            </h2>
          </div>
          {selectedAgentId && (
            <button
              type="button"
              onClick={() => setSelectedAgentId('')}
              className="text-xs text-violet-400 hover:underline"
            >
              Show all agents
            </button>
          )}
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-zinc-800 text-[11px] uppercase tracking-wider text-zinc-500">
                <th className="px-5 py-3">Timestamp</th>
                <th className="px-5 py-3">Agent</th>
                <th className="px-5 py-3">Adapter / Model</th>
                <th className="px-5 py-3 text-right">Tokens (In / Out)</th>
                <th className="px-5 py-3 text-right">Microcents</th>
                <th className="px-5 py-3 text-right">USD</th>
                <th className="px-5 py-3 text-right">Run</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800/60">
              {filteredEvents.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-5 py-8 text-center text-zinc-500">
                    {loading
                      ? 'Loading cost events…'
                      : 'No metered heartbeat cost events recorded yet.'}
                  </td>
                </tr>
              ) : (
                filteredEvents.map((ev) => (
                  <tr key={ev._id} className="hover:bg-zinc-800/40">
                    <td className="px-5 py-3 text-zinc-400">
                      {new Date(ev.createdAt).toLocaleString()}
                    </td>
                    <td className="px-5 py-3 font-medium text-zinc-200">
                      {ev.agentName || 'Agent'}{' '}
                      <span className="text-zinc-500">({ev.agentRole})</span>
                    </td>
                    <td className="px-5 py-3 font-mono text-[11px] text-zinc-300">
                      {ev.adapter} / {ev.model}
                    </td>
                    <td className="px-5 py-3 text-right font-mono text-zinc-400">
                      {ev.inputTokens.toLocaleString()} / {ev.outputTokens.toLocaleString()}
                    </td>
                    <td className="px-5 py-3 text-right font-mono text-zinc-300">
                      {ev.costMicrocents.toLocaleString()}
                    </td>
                    <td className="px-5 py-3 text-right font-mono text-emerald-300">
                      {formatUsd(ev.costMicrocents)}
                    </td>
                    <td className="px-5 py-3 text-right">
                      {ev.runId ? (
                        <button
                          type="button"
                          onClick={() => setConsoleRunId(ev.runId!)}
                          className="inline-flex items-center gap-1 rounded border border-cyan-800/60 bg-cyan-950/40 px-2 py-1 text-[11px] text-cyan-300 hover:bg-cyan-900/50"
                        >
                          <Terminal className="h-3 w-3" />
                          Console
                        </button>
                      ) : (
                        <span className="text-zinc-600">—</span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      <RunConsole
        runId={consoleRunId}
        companyId={companyId}
        onClose={() => setConsoleRunId(null)}
      />
    </div>
  );
}
