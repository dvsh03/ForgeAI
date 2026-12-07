import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Edit3, Pause, Play, Plus, RotateCw, Terminal, Trash2 } from 'lucide-react';
import type { Agent, AgentAdapterType, AgentRole } from '../types/models';
import { apiDelete, apiGet, apiPost } from '../lib/api';
import AgentDrawer from '../components/AgentDrawer';
import AnimatedDialog from '../components/AnimatedDialog';
import ModelSelectorField from '../components/ModelSelectorField';
import RunConsole from '../components/RunConsole';
import VaultKeySelector from '../components/VaultKeySelector';

export default function OrgChart({ companyId }: { companyId: string }) {
  const queryClient = useQueryClient();
  const [agents, setAgents] = useState<Agent[]>([]);
  const [selected, setSelected] = useState<Agent | null>(null);
  const [loading, setLoading] = useState(true);
  const [hireOpen, setHireOpen] = useState(false);
  const [hireManualMode, setHireManualMode] = useState(false);
  const [hiring, setHiring] = useState(false);
  const [hireError, setHireError] = useState('');
  const [loadError, setLoadError] = useState('');
  const [actionMessage, setActionMessage] = useState('');
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [lastRunId, setLastRunId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Agent | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [hireForm, setHireForm] = useState({
    name: '',
    title: '',
    role: 'engineer' as AgentRole,
    adapterType: 'groq_llm' as AgentAdapterType,
    model: 'llama-3.3-70b-versatile',
    baseUrl: '',
    secretKeyName: '',
    webhookUrl: '',
    budgetMonthlyCents: 250,
    reportsTo: '',
  });

  useEffect(() => {
    setLoading(true);
    setLoadError('');
    apiGet<{ agents: Agent[] }>(`/api/companies/${companyId}/agents`)
      .then((response) => setAgents(response.agents || []))
      .catch((error) => {
        setAgents([]);
        setLoadError(error instanceof Error ? error.message : 'Unable to load organizational chart.');
      })
      .finally(() => setLoading(false));
  }, [companyId]);

  const updateStatus = async (agent: Agent, action: 'pause' | 'resume' | 'invoke') => {
    setActionMessage('');
    try {
      if (action === 'invoke') {
        const response = await apiPost<{ runId?: string; message?: string }>(`/api/agents/${agent._id}/invoke`);
        setActionMessage(`Heartbeat triggered for ${agent.name}.`);
        if (response.runId) {
          setLastRunId(response.runId);
          setActiveRunId(response.runId);
        }
        return;
      }
      const response = await apiPost<{ agent: Agent }>(`/api/agents/${agent._id}/${action}`);
      setAgents((current) => current.map((item) => item._id === agent._id ? response.agent : item));
      void queryClient.invalidateQueries({ queryKey: ['agents', companyId] });
    } catch (error) {
      setActionMessage(error instanceof Error ? error.message : 'Unable to update agent.');
    }
  };

  const hireAgent = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setHiring(true);
    setHireError('');
    setActionMessage('');
    try {
      const response = await apiPost<{ agent?: Agent; pendingApproval?: boolean; message?: string }>(
        `/api/companies/${companyId}/agents`,
        {
          ...hireForm,
          reportsTo: hireForm.reportsTo || null,
        },
      );
      if (response.pendingApproval || !response.agent) {
        setActionMessage(`Hire request for ${hireForm.name} queued in Approvals Inbox.`);
      } else {
        setAgents((current) => [...current, response.agent!]);
        void queryClient.invalidateQueries({ queryKey: ['agents', companyId] });
      }
      setHireOpen(false);
      setHireManualMode(false);
      setHireForm({
        name: '',
        title: '',
        role: 'engineer',
        adapterType: 'groq_llm',
        model: 'llama-3.3-70b-versatile',
        baseUrl: '',
        secretKeyName: '',
        webhookUrl: '',
        budgetMonthlyCents: 250,
        reportsTo: '',
      });
    } catch (error) {
      setHireError(error instanceof Error ? error.message : 'Unable to hire agent.');
    } finally {
      setHiring(false);
    }
  };

  const confirmDeleteAgent = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    setDeleteError('');
    try {
      await apiDelete(`/api/agents/${deleteTarget._id}`);
      const removedId = deleteTarget._id;
      const removedName = deleteTarget.name;
      setAgents((current) =>
        current
          .filter((item) => item._id !== removedId)
          .map((item) => (item.reportsTo === removedId ? { ...item, reportsTo: null } : item)),
      );
      if (selected?._id === removedId) {
        setSelected(null);
      }
      setDeleteTarget(null);
      setActionMessage(`Removed ${removedName} from the workforce.`);
      void queryClient.invalidateQueries({ queryKey: ['agents', companyId] });
      void queryClient.invalidateQueries({ queryKey: ['issues', companyId] });
    } catch (error) {
      setDeleteError(error instanceof Error ? error.message : 'Unable to remove agent.');
    } finally {
      setDeleting(false);
    }
  };

  const agentIds = new Set(agents.map((a) => a._id));
  const roots = agents.filter((agent) => !agent.reportsTo || !agentIds.has(agent.reportsTo));

  return (
    <div className="h-full overflow-auto bg-zinc-950 p-6">
      <header className="mb-8 flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold text-zinc-100">Interactive Org Chart</h1>
          <p className="mt-1 text-xs text-zinc-500">{agents.length} agents across the workforce</p>
        </div>
        <button type="button" onClick={() => setHireOpen(true)} className="flex items-center gap-2 rounded-md bg-violet-600 px-3 py-2 text-xs font-semibold text-white transition-colors hover:bg-violet-500">
          <Plus className="h-3.5 w-3.5" />Hire Agent
        </button>
      </header>
      {actionMessage && (
        <div role="status" className="mb-4 flex items-center justify-between rounded-md border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs text-zinc-300">
          <span>{actionMessage}</span>
          {lastRunId && (
            <button
              type="button"
              onClick={() => setActiveRunId(lastRunId)}
              className="inline-flex items-center gap-1.5 rounded border border-violet-500/40 bg-violet-900/40 px-2.5 py-1 text-xs font-medium text-violet-200 transition-colors hover:bg-violet-800/60"
            >
              <Terminal className="h-3 w-3 text-violet-400" />
              Watch Live Console
            </button>
          )}
        </div>
      )}
      {loadError && (
        <p role="alert" className="mb-4 rounded-md border border-red-500/30 bg-red-500/5 px-3 py-2 text-xs text-red-300">
          {loadError}
        </p>
      )}

      {loading ? (
        <div className="flex h-64 items-center justify-center text-sm text-zinc-500">Loading organizational structure...</div>
      ) : roots.length === 0 ? (
        <div className="rounded-xl border border-zinc-800 bg-zinc-900 p-10 text-center text-sm text-zinc-500">
          No agents in this workspace yet. Click &ldquo;Hire Agent&rdquo; or seed the demo startup from Settings.
        </div>
      ) : (
        <div className="flex min-w-max justify-center">
          {roots.map((root) => (
            <OrgBranch
              key={root._id}
              agent={root}
              agents={agents}
              onSelect={setSelected}
              onAction={updateStatus}
              onDelete={(target) => {
                setDeleteError('');
                setDeleteTarget(target);
              }}
            />
          ))}
        </div>
      )}

      {selected && (
        <AgentDrawer
          agent={selected}
          onClose={() => setSelected(null)}
          onUpdated={(updated) => {
            setSelected(updated);
            setAgents((current) => current.map((item) => item._id === updated._id ? updated : item));
            void queryClient.invalidateQueries({ queryKey: ['agents', companyId] });
          }}
          onRequestDelete={(target) => {
            setDeleteError('');
            setDeleteTarget(target);
          }}
        />
      )}
      {hireOpen && (
        <AnimatedDialog
          title="Hire an agent"
          description="Add a specialist to this company and configure its first monthly budget."
          onClose={() => setHireOpen(false)}
        >
          <form onSubmit={hireAgent} className="space-y-4 p-5">
            <div className="grid grid-cols-2 gap-3">
              <label className="text-xs text-zinc-400">Agent name
                <input required maxLength={100} value={hireForm.name} onChange={(event) => setHireForm({ ...hireForm, name: event.target.value })} placeholder="e.g. Nova" className="dialog-input" />
              </label>
              <label className="text-xs text-zinc-400">Title
                <input required maxLength={100} value={hireForm.title} onChange={(event) => setHireForm({ ...hireForm, title: event.target.value })} placeholder="e.g. Product Analyst" className="dialog-input" />
              </label>
              <label className="text-xs text-zinc-400">Role
                <select value={hireForm.role} onChange={(event) => setHireForm({ ...hireForm, role: event.target.value as AgentRole })} className="dialog-input">
                  {(['ceo', 'cto', 'engineer', 'researcher', 'marketer', 'qa', 'general'] as AgentRole[]).map((role) => <option key={role} value={role}>{role[0].toUpperCase() + role.slice(1)}</option>)}
                </select>
              </label>
              <label className="text-xs text-zinc-400">Reports to
                <select value={hireForm.reportsTo} onChange={(event) => setHireForm({ ...hireForm, reportsTo: event.target.value })} className="dialog-input">
                  <option value="">No manager</option>
                  {agents.map((agent) => <option key={agent._id} value={agent._id}>{agent.name}</option>)}
                </select>
              </label>
              <VaultKeySelector
                companyId={companyId}
                label="AI adapter"
                value={hireForm.secretKeyName}
                isManualMode={hireManualMode}
                autoSelectFirstIfEmpty
                refreshTrigger={hireOpen}
                onSelect={(sel) => {
                  setHireManualMode(Boolean(sel.isManualMode));
                  setHireForm((prev) => ({
                    ...prev,
                    secretKeyName: sel.secretKeyName,
                    ...(sel.adapterType ? { adapterType: sel.adapterType } : {}),
                    ...(sel.baseUrl !== undefined ? { baseUrl: sel.baseUrl } : {}),
                  }));
                }}
              />
              <label className="text-xs text-zinc-400">Monthly budget (cents)
                <input type="number" min="0" required value={hireForm.budgetMonthlyCents} onChange={(event) => setHireForm({ ...hireForm, budgetMonthlyCents: Number(event.target.value) })} className="dialog-input" />
              </label>
            </div>
            {hireManualMode && (
              <>
                <label className="block text-xs text-zinc-400">Advanced Provider Type
                  <select value={hireForm.adapterType} onChange={(event) => {
                    const adapterType = event.target.value as AgentAdapterType;
                    if (adapterType === 'gemini_llm') {
                      setHireForm({ ...hireForm, adapterType, model: 'gemini-3.5-flash-lite', baseUrl: '', secretKeyName: 'GEMINI_API_KEY' });
                    } else if (adapterType === 'openai_compatible') {
                      setHireForm({ ...hireForm, adapterType, model: 'meta-llama/llama-3.3-70b-instruct:free', baseUrl: 'https://openrouter.ai/api/v1', secretKeyName: 'OPENROUTER_API_KEY' });
                    } else if (adapterType === 'anthropic_llm') {
                      setHireForm({ ...hireForm, adapterType, model: 'claude-3-5-sonnet-latest', baseUrl: '', secretKeyName: 'ANTHROPIC_API_KEY' });
                    } else {
                      setHireForm({ ...hireForm, adapterType, model: 'llama-3.3-70b-versatile', baseUrl: '', secretKeyName: '' });
                    }
                  }} className="dialog-input">
                    <option value="groq_llm">Groq</option>
                    <option value="gemini_llm">Gemini</option>
                    <option value="openai_compatible">Universal (OpenRouter / OpenAI / DeepSeek / Ollama)</option>
                    <option value="anthropic_llm">Anthropic Claude</option>
                    <option value="http_webhook">HTTP Webhook</option>
                  </select>
                </label>
                {hireForm.adapterType === 'openai_compatible' && (
                  <div className="space-y-2 rounded-lg border border-zinc-800 bg-zinc-900/60 p-3">
                    <div className="flex flex-wrap gap-1.5">
                      {[
                        { label: 'OpenRouter Free', baseUrl: 'https://openrouter.ai/api/v1', model: 'meta-llama/llama-3.3-70b-instruct:free', key: 'OPENROUTER_API_KEY' },
                        { label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', key: 'OPENAI_API_KEY' },
                        { label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', key: 'DEEPSEEK_API_KEY' },
                        { label: 'Ollama Local', baseUrl: 'http://localhost:11434/v1', model: 'llama3.2', key: '' },
                      ].map((preset) => (
                        <button
                          key={preset.label}
                          type="button"
                          onClick={() => setHireForm({ ...hireForm, baseUrl: preset.baseUrl, model: preset.model, secretKeyName: preset.key })}
                          className="rounded-full border border-zinc-700 bg-zinc-950 px-2.5 py-0.5 text-[10px] text-zinc-300 hover:border-violet-500"
                        >
                          {preset.label}
                        </button>
                      ))}
                    </div>
                    <div className="grid grid-cols-2 gap-2.5">
                      <label className="text-[11px] text-zinc-400">Base URL
                        <input value={hireForm.baseUrl} onChange={(e) => setHireForm({ ...hireForm, baseUrl: e.target.value })} placeholder="https://openrouter.ai/api/v1" className="dialog-input font-mono text-xs" />
                      </label>
                      <label className="text-[11px] text-zinc-400">Vault Key Name
                        <input value={hireForm.secretKeyName} onChange={(e) => setHireForm({ ...hireForm, secretKeyName: e.target.value.toUpperCase() })} placeholder="OPENROUTER_API_KEY" className="dialog-input font-mono text-xs" />
                      </label>
                    </div>
                  </div>
                )}
                {hireForm.adapterType === 'anthropic_llm' && (
                  <label className="block text-xs text-zinc-400">Vault Secret Key Name
                    <input value={hireForm.secretKeyName} onChange={(e) => setHireForm({ ...hireForm, secretKeyName: e.target.value.toUpperCase() })} placeholder="ANTHROPIC_API_KEY" className="dialog-input font-mono" />
                  </label>
                )}
                {hireForm.adapterType === 'http_webhook' && (
                  <label className="block text-xs text-zinc-400">Webhook URL
                    <input type="url" value={hireForm.webhookUrl} onChange={(e) => setHireForm({ ...hireForm, webhookUrl: e.target.value })} placeholder="https://your-agent.example.com/run" className="dialog-input font-mono" />
                  </label>
                )}
              </>
            )}
            <ModelSelectorField
              companyId={companyId}
              adapterType={hireForm.adapterType}
              baseUrl={hireForm.baseUrl}
              secretKeyName={hireForm.secretKeyName}
              value={hireForm.model}
              onChange={(nextModel) => setHireForm((prev) => ({ ...prev, model: nextModel }))}
              autoFillOnAdapterChange
            />
            {hireError && <p role="alert" className="text-xs text-red-400">{hireError}</p>}
            <div className="flex justify-end gap-2 border-t border-zinc-800 pt-4">
              <button type="button" onClick={() => setHireOpen(false)} className="rounded-md border border-zinc-700 px-3 py-2 text-xs text-zinc-300 hover:bg-zinc-800">Cancel</button>
              <button type="submit" disabled={hiring} className="rounded-md bg-violet-600 px-4 py-2 text-xs font-semibold text-white hover:bg-violet-500 disabled:opacity-50">{hiring ? 'Hiring...' : 'Create agent'}</button>
            </div>
          </form>
        </AnimatedDialog>
      )}

      {activeRunId && (
        <RunConsole
          runId={activeRunId}
          onClose={() => setActiveRunId(null)}
        />
      )}

      {deleteTarget && (
        <AnimatedDialog
          title="Remove agent"
          description={`Remove ${deleteTarget.name} from the Org Chart? Assigned tickets will be unassigned, while cost and audit history are preserved.`}
          onClose={() => {
            if (!deleting) setDeleteTarget(null);
          }}
        >
          <div className="space-y-4 p-5">
            {deleteError && <p role="alert" className="text-xs text-red-400">{deleteError}</p>}
            <div className="flex justify-end gap-2 border-t border-zinc-800 pt-4">
              <button
                type="button"
                disabled={deleting}
                onClick={() => setDeleteTarget(null)}
                className="rounded-md border border-zinc-700 px-3 py-2 text-xs text-zinc-300 hover:bg-zinc-800"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={() => void confirmDeleteAgent()}
                className="rounded-md bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-500 disabled:opacity-50"
              >
                {deleting ? 'Removing...' : 'Remove Agent'}
              </button>
            </div>
          </div>
        </AnimatedDialog>
      )}
    </div>
  );
}

function OrgBranch({
  agent,
  agents,
  onSelect,
  onAction,
  onDelete,
  visited = new Set<string>(),
}: {
  agent: Agent;
  agents: Agent[];
  onSelect: (agent: Agent) => void;
  onAction: (agent: Agent, action: 'pause' | 'resume' | 'invoke') => Promise<void>;
  onDelete: (agent: Agent) => void;
  visited?: Set<string>;
}) {
  if (visited.has(agent._id)) return null;
  const nextVisited = new Set(visited);
  nextVisited.add(agent._id);
  const children = agents.filter((item) => item.reportsTo === agent._id && !nextVisited.has(item._id));
  const limit = agent.budgetMonthlyCents * 10000;
  const percent = limit ? Math.min(100, (agent.spentMonthlyMicrocents / limit) * 100) : 0;
  const statusStyles: Record<Agent['status'], string> = {
    idle: 'bg-emerald-500',
    running: 'animate-pulse bg-blue-500',
    paused: 'bg-slate-500',
    budget_stopped: 'bg-red-500',
    error: 'bg-red-500',
    terminated: 'bg-zinc-600',
  };

  return (
    <div className="flex flex-col items-center">
      <div className="content-rise-in w-[260px] rounded-xl border border-zinc-800 bg-zinc-900 p-3 shadow-lg">
        <div className="flex items-center gap-3">
          <div className="relative flex h-9 w-9 items-center justify-center rounded-lg bg-violet-600/20 text-sm font-bold text-violet-300">
            {agent.name.charAt(0)}
            <span className={`absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-zinc-900 ${statusStyles[agent.status]}`} />
          </div>
          <div className="min-w-0">
            <p className="truncate text-xs font-semibold text-zinc-100">{agent.name}</p>
            <p className="mt-0.5 truncate text-[10px] uppercase text-zinc-500">{agent.title || agent.role}</p>
          </div>
        </div>
        <div className="mt-3 flex items-center justify-between text-[10px]">
          <span className="rounded border border-zinc-700 px-1.5 py-0.5 font-mono text-zinc-400">{agent.adapterType.replace('_llm', '').toUpperCase()}</span>
          <span className="text-zinc-500">${(agent.spentMonthlyMicrocents / 1000000).toFixed(2)} / ${(agent.budgetMonthlyCents / 100).toFixed(2)}</span>
        </div>
        <div className="mt-2 h-1 overflow-hidden rounded-full bg-zinc-800"><div className="h-full bg-violet-500" style={{ width: `${percent}%` }} /></div>
        <div className="mt-3 flex gap-1.5">
          <button type="button" onClick={() => onAction(agent, 'invoke')} className="flex flex-1 items-center justify-center gap-1 rounded-md border border-zinc-700 py-1.5 text-[10px] text-zinc-300 hover:bg-zinc-800"><Play className="h-3 w-3" />Run</button>
          <button type="button" onClick={() => onAction(agent, agent.status === 'paused' ? 'resume' : 'pause')} className="rounded-md border border-zinc-700 px-2 py-1.5 text-zinc-400 hover:bg-zinc-800">{agent.status === 'paused' ? <RotateCw className="h-3 w-3" /> : <Pause className="h-3 w-3" />}</button>
          <button type="button" onClick={() => onSelect(agent)} title="Edit agent" className="rounded-md border border-zinc-700 px-2 py-1.5 text-zinc-400 hover:bg-zinc-800"><Edit3 className="h-3 w-3" /></button>
          <button type="button" onClick={() => onDelete(agent)} title="Remove agent" className="rounded-md border border-zinc-700 px-2 py-1.5 text-zinc-500 hover:border-red-500/40 hover:text-red-300"><Trash2 className="h-3 w-3" /></button>
        </div>
      </div>
      {children.length > 0 && (
        <>
          <div className="h-8 w-px bg-zinc-700" />
          <div className="flex gap-8 border-t border-zinc-700 pt-8">
            {children.map((child) => (
              <div key={child._id} className="relative before:absolute before:-top-8 before:left-1/2 before:h-8 before:w-px before:bg-zinc-700">
                <OrgBranch agent={child} agents={agents} onSelect={onSelect} onAction={onAction} onDelete={onDelete} visited={nextVisited} />
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
