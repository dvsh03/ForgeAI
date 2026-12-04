import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Inbox as InboxIcon,
  Lock,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  XCircle,
} from 'lucide-react';
import { apiGet, apiPost } from '../lib/api';
import type { InboxItem, InboxResponse } from '../types/models';
import RunConsole from '../components/RunConsole';
import { useToast } from '../components/ToastProvider';

type FilterKind = 'all' | InboxItem['kind'];

export default function InboxPage({ companyId }: { companyId: string }) {
  const toast = useToast();
  const [data, setData] = useState<InboxResponse | null>(null);
  const [filter, setFilter] = useState<FilterKind>('all');
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [consoleRunId, setConsoleRunId] = useState<string | null>(null);

  const loadInbox = useCallback(async () => {
    try {
      const res = await apiGet<InboxResponse>(`/api/companies/${companyId}/inbox`);
      setData(res);
    } catch (err) {
      toast.error(
        'Failed to load inbox',
        err instanceof Error ? err.message : undefined,
      );
    } finally {
      setLoading(false);
    }
  }, [companyId, toast]);

  useEffect(() => {
    setLoading(true);
    void loadInbox();
  }, [loadInbox]);

  const handleAction = async (item: InboxItem, action: 'approve' | 'reject' | 'resolve_budget' | 'qa_pass') => {
    setBusyId(item.id);
    try {
      if (action === 'approve' || action === 'reject') {
        await apiPost(`/api/approvals/${item.entityId}/decide`, {
          decision: action === 'approve' ? 'approved' : 'rejected',
          decisionNote: `${action === 'approve' ? 'Approved' : 'Rejected'} from Exception Inbox.`,
        });
        toast.success(`Approval ${action === 'approve' ? 'approved' : 'rejected'}`);
      } else if (action === 'resolve_budget') {
        const cap = Number(item.meta.budgetMonthlyCents || 100);
        const spentMicro = Number(item.meta.spentMonthlyMicrocents || 0);
        const nextBudget = Math.max(cap + 200, Math.ceil(spentMicro / 10000) + 100);
        await apiPost(`/api/budget-incidents/${item.entityId}/resolve`, {
          newBudgetMonthlyCents: nextBudget,
          resolutionNote: 'Resolved from Exception Inbox.',
        });
        toast.success('Budget limit raised & agent resumed');
      } else if (action === 'qa_pass') {
        await apiPost(`/api/issues/${item.entityId}/qa-review`, {
          passed: true,
          feedback: 'Approved from Exception Inbox.',
        });
        toast.success('Ticket QA approved -> Done');
      }
      await loadInbox();
    } catch (err) {
      toast.error(
        'Action failed',
        err instanceof Error ? err.message : undefined,
      );
    } finally {
      setBusyId(null);
    }
  };

  const items = (data?.items || []).filter(
    (item) => filter === 'all' || item.kind === filter,
  );

  const summary = data?.summary;

  return (
    <div className="h-full overflow-y-auto bg-zinc-950 p-6">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-zinc-100">Exception Inbox</h1>
          <p className="mt-1 text-xs text-zinc-500">
            Triage budget hard-stops, pending governance approvals, failed runs, QA gates, and blocked work.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadInbox()}
          className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-xs text-zinc-300 hover:bg-zinc-800"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {/* Filter Pills */}
      <div className="mb-6 flex flex-wrap gap-2">
        {(
          [
            ['all', `All (${summary?.total ?? 0})`],
            ['budget_incident', `Budget Stops (${summary?.budgetIncidents ?? 0})`],
            ['approval', `Approvals (${summary?.approvals ?? 0})`],
            ['qa_review', `QA Review (${summary?.qaReviews ?? 0})`],
            ['failed_run', `Failed Runs (${summary?.failedRuns ?? 0})`],
            ['blocked_issue', `Blocked (${summary?.blockedIssues ?? 0})`],
          ] as Array<[FilterKind, string]>
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setFilter(key)}
            className={`rounded-full border px-3 py-1 text-xs transition-colors ${
              filter === key
                ? 'border-violet-500 bg-violet-600/20 text-violet-200'
                : 'border-zinc-800 bg-zinc-900 text-zinc-400 hover:text-zinc-200'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="space-y-3">
          {[0, 1, 2].map((idx) => (
            <div key={idx} className="h-20 animate-pulse rounded-xl bg-zinc-900" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-10 text-center">
          <InboxIcon className="mx-auto h-8 w-8 text-emerald-400" />
          <p className="mt-3 text-sm font-medium text-zinc-200">Inbox zero</p>
          <p className="mt-1 text-xs text-zinc-500">
            No pending approvals, budget stops, failed runs, or QA bottlenecks.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {items.map((item) => (
            <div
              key={item.id}
              className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-zinc-800 bg-zinc-900 p-4"
            >
              <div className="flex items-start gap-3">
                {item.kind === 'budget_incident' && (
                  <AlertTriangle className="mt-0.5 h-4 w-4 text-red-400" />
                )}
                {item.kind === 'approval' && (
                  <ShieldAlert className="mt-0.5 h-4 w-4 text-amber-400" />
                )}
                {item.kind === 'qa_review' && (
                  <ShieldCheck className="mt-0.5 h-4 w-4 text-purple-400" />
                )}
                {item.kind === 'failed_run' && (
                  <XCircle className="mt-0.5 h-4 w-4 text-red-400" />
                )}
                {item.kind === 'blocked_issue' && (
                  <Lock className="mt-0.5 h-4 w-4 text-amber-400" />
                )}

                <div>
                  <p className="text-sm font-medium text-zinc-100">{item.title}</p>
                  <p className="mt-0.5 text-xs text-zinc-400">{item.subtitle}</p>
                  <p className="mt-1 text-[10px] text-zinc-500">
                    {new Date(item.createdAt).toLocaleString()}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                {item.kind === 'budget_incident' && (
                  <button
                    type="button"
                    disabled={busyId === item.id}
                    onClick={() => void handleAction(item, 'resolve_budget')}
                    className="rounded-md bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-500 disabled:opacity-50"
                  >
                    Raise Cap (+$2) &amp; Resume
                  </button>
                )}

                {item.kind === 'approval' && (
                  <>
                    <button
                      type="button"
                      disabled={busyId === item.id}
                      onClick={() => void handleAction(item, 'approve')}
                      className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      Approve
                    </button>
                    <button
                      type="button"
                      disabled={busyId === item.id}
                      onClick={() => void handleAction(item, 'reject')}
                      className="rounded-md border border-zinc-700 px-3 py-1.5 text-xs text-zinc-300 hover:bg-zinc-800 disabled:opacity-50"
                    >
                      Reject
                    </button>
                  </>
                )}

                {item.kind === 'qa_review' && (
                  <>
                    <button
                      type="button"
                      disabled={busyId === item.id}
                      onClick={() => void handleAction(item, 'qa_pass')}
                      className="rounded-md bg-purple-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-purple-500 disabled:opacity-50"
                    >
                      Approve -&gt; Done
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        window.location.hash = '/issues';
                      }}
                      className="rounded-md border border-zinc-700 px-3 py-1.5 text-xs text-zinc-300 hover:bg-zinc-800"
                    >
                      Inspect Ticket
                    </button>
                  </>
                )}

                {item.kind === 'failed_run' && (
                  <button
                    type="button"
                    onClick={() => setConsoleRunId(item.entityId)}
                    className="inline-flex items-center gap-1.5 rounded-md border border-cyan-700/60 bg-cyan-950/50 px-3 py-1.5 text-xs text-cyan-300 hover:bg-cyan-900/50"
                  >
                    <Terminal className="h-3.5 w-3.5" />
                    Watch Console
                  </button>
                )}

                {item.kind === 'blocked_issue' && (
                  <button
                    type="button"
                    onClick={() => {
                      window.location.hash = '/issues';
                    }}
                    className="rounded-md border border-zinc-700 px-3 py-1.5 text-xs text-zinc-300 hover:bg-zinc-800"
                  >
                    Open Board
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      <RunConsole
        runId={consoleRunId}
        companyId={companyId}
        onClose={() => setConsoleRunId(null)}
      />
    </div>
  );
}
