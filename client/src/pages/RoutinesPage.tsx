import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  Bot,
  CalendarClock,
  Clock,
  Pause,
  Play,
  Plus,
  Sparkles,
  Trash2,
  Zap,
} from 'lucide-react';
import { apiDelete, apiGet, apiPatch, apiPost } from '../lib/api';
import type {
  Agent,
  AgentScheduleSummary,
  Goal,
  IssuePriority,
  Project,
  Routine,
} from '../types/models';
import AnimatedDialog from '../components/AnimatedDialog';
import { useToast } from '../components/ToastProvider';

interface RoutineTemplate {
  id: string;
  name: string;
  description: string;
  cronExpression: string;
  scheduleLabel: string;
  priority: IssuePriority;
  promptTemplate: string;
}

const ROUTINE_TEMPLATES: RoutineTemplate[] = [
  {
    id: 'wiki-industry-research',
    name: 'Daily Industry Research via Wikipedia',
    description: 'Uses zero-key wikipedia_search to research AI & cloud trends and attach a Markdown briefing.',
    cronExpression: '0 9 * * *',
    scheduleLabel: 'Daily 9:00 AM',
    priority: 'medium',
    promptTemplate:
      'Use wikipedia_search to research the latest developments in Autonomous AI Agents and Agentic Workflows. Summarize 3 key takeaways, attach a formatted Markdown report via attach_deliverable, and call submit_for_review.',
  },
  {
    id: 'weekly-cost-digest',
    name: 'Weekly Cost & Audit Digest',
    description: 'Reviews workspace spend, idle budgets, and governance approvals every Monday morning.',
    cronExpression: '0 10 * * 1',
    scheduleLabel: 'Mondays 10:00 AM',
    priority: 'low',
    promptTemplate:
      'Compile a Weekly Cost & Governance Audit Digest: review current sprint priorities, flag potential budget optimizations, attach the executive summary as a Markdown deliverable, and submit_for_review.',
  },
  {
    id: 'competitor-web-brief',
    name: 'Daily AI Competitor Briefing',
    description: 'Combines wikipedia_search + fetch_public_url to track AI orchestration tools and updates.',
    cronExpression: '0 8 * * 1-5',
    scheduleLabel: 'Weekdays 8:00 AM',
    priority: 'high',
    promptTemplate:
      'Run wikipedia_search on LLM orchestration frameworks and gather verified context. Attach a structured competitive comparison report in Markdown via attach_deliverable and submit_for_review.',
  },
  {
    id: 'qa-deliverable-sweep',
    name: 'Automated QA & Deliverable Sweep',
    description: 'Periodic quality audit checking incomplete acceptance criteria and deliverables.',
    cronExpression: '*/30 * * * *',
    scheduleLabel: 'Every 30 mins',
    priority: 'high',
    promptTemplate:
      'Audit open engineering tasks for missing acceptance criteria, security checks, or test evidence. Post concrete actionable feedback or attach QA verification report and submit_for_review.',
  },
];

export default function RoutinesPage({ companyId }: { companyId: string }) {
  const toast = useToast();
  const [routines, setRoutines] = useState<Routine[]>([]);
  const [agentSchedules, setAgentSchedules] = useState<AgentScheduleSummary[]>([]);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [goals, setGoals] = useState<Goal[]>([]);
  const [loading, setLoading] = useState(true);
  const [createOpen, setCreateOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [launchingTemplateId, setLaunchingTemplateId] = useState<string | null>(null);

  const [form, setForm] = useState({
    name: '',
    description: '',
    agentId: '',
    cronExpression: '0 9 * * *',
    promptTemplate: '',
    priority: 'medium' as IssuePriority,
    projectId: '',
    goalId: '',
  });

  const loadRoutines = useCallback(async () => {
    try {
      const [routRes, agentsRes, projRes, goalsRes] = await Promise.all([
        apiGet<{ routines: Routine[]; agentSchedules: AgentScheduleSummary[] }>(
          `/api/companies/${companyId}/routines`,
        ),
        apiGet<{ agents: Agent[] }>(`/api/companies/${companyId}/agents`).catch(
          () => ({ agents: [] }),
        ),
        apiGet<{ projects: Project[] }>(`/api/companies/${companyId}/projects`).catch(
          () => ({ projects: [] }),
        ),
        apiGet<Goal[]>(`/api/companies/${companyId}/goals`).catch(() => []),
      ]);
      setRoutines(routRes.routines || []);
      setAgentSchedules(routRes.agentSchedules || []);
      setAgents(agentsRes.agents || []);
      setProjects(projRes.projects || []);
      setGoals(Array.isArray(goalsRes) ? goalsRes : []);
    } catch (err) {
      toast.error(
        'Failed to load routines',
        err instanceof Error ? err.message : undefined,
      );
    } finally {
      setLoading(false);
    }
  }, [companyId, toast]);

  useEffect(() => {
    setLoading(true);
    void loadRoutines();
  }, [loadRoutines]);

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    if (!form.name.trim() || !form.agentId || !form.promptTemplate.trim()) return;
    setSaving(true);
    try {
      await apiPost(`/api/companies/${companyId}/routines`, {
        name: form.name.trim(),
        description: form.description.trim(),
        agentId: form.agentId,
        cronExpression: form.cronExpression.trim(),
        promptTemplate: form.promptTemplate.trim(),
        priority: form.priority,
        projectId: form.projectId || null,
        goalId: form.goalId || null,
      });
      setCreateOpen(false);
      setForm({
        name: '',
        description: '',
        agentId: '',
        cronExpression: '0 9 * * *',
        promptTemplate: '',
        priority: 'medium',
        projectId: '',
        goalId: '',
      });
      toast.success('Routine created');
      await loadRoutines();
    } catch (err) {
      toast.error(
        'Failed to create routine',
        err instanceof Error ? err.message : undefined,
      );
    } finally {
      setSaving(false);
    }
  };

  const handleRunNow = async (routine: Routine) => {
    try {
      const res = await apiPost<{ issue?: { issueKey?: string } }>(
        `/api/routines/${routine._id}/run`,
      );
      toast.success(
        'Routine triggered',
        res.issue?.issueKey
          ? `Created ticket ${res.issue.issueKey} & woke ${routine.agentName || 'agent'}.`
          : undefined,
      );
      await loadRoutines();
    } catch (err) {
      toast.error(
        'Failed to run routine',
        err instanceof Error ? err.message : undefined,
      );
    }
  };

  const handleToggle = async (routine: Routine) => {
    try {
      await apiPatch(`/api/routines/${routine._id}`, {
        enabled: !routine.enabled,
      });
      setRoutines((prev) =>
        prev.map((r) =>
          r._id === routine._id ? { ...r, enabled: !routine.enabled } : r,
        ),
      );
      toast.info(routine.enabled ? 'Routine paused' : 'Routine enabled');
    } catch (err) {
      toast.error(
        'Unable to update routine',
        err instanceof Error ? err.message : undefined,
      );
    }
  };

  const handleDelete = async (routineId: string) => {
    try {
      await apiDelete(`/api/routines/${routineId}`);
      setRoutines((prev) => prev.filter((r) => r._id !== routineId));
      toast.success('Routine deleted');
    } catch (err) {
      toast.error(
        'Unable to delete routine',
        err instanceof Error ? err.message : undefined,
      );
    }
  };

  const handleCustomizeTemplate = (tpl: RoutineTemplate) => {
    const defaultAgent = agents.find((a) => a.status !== 'terminated') || agents[0];
    setForm({
      name: tpl.name,
      description: tpl.description,
      agentId: defaultAgent?._id || '',
      cronExpression: tpl.cronExpression,
      promptTemplate: tpl.promptTemplate,
      priority: tpl.priority,
      projectId: '',
      goalId: '',
    });
    setCreateOpen(true);
  };

  const handleOneClickTemplate = async (tpl: RoutineTemplate) => {
    const defaultAgent = agents.find((a) => a.status !== 'terminated') || agents[0];
    if (!defaultAgent) {
      toast.warning('Hire an agent first', 'Opening template form so you can assign an agent once hired.');
      handleCustomizeTemplate(tpl);
      return;
    }

    setLaunchingTemplateId(tpl.id);
    try {
      await apiPost(`/api/companies/${companyId}/routines`, {
        name: tpl.name,
        description: tpl.description,
        agentId: defaultAgent._id,
        cronExpression: tpl.cronExpression,
        promptTemplate: tpl.promptTemplate,
        priority: tpl.priority,
        enabled: true,
      });
      toast.success('1-Click Routine Activated', `${tpl.name} scheduled for ${defaultAgent.name}.`);
      await loadRoutines();
    } catch (err) {
      toast.error('Failed to launch template', err instanceof Error ? err.message : undefined);
    } finally {
      setLaunchingTemplateId(null);
    }
  };

  return (
    <div className="h-full overflow-y-auto bg-zinc-950 p-6">
      <div className="mb-6 flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold text-zinc-100">
            Routines &amp; Schedules
          </h1>
          <p className="mt-1 text-xs text-zinc-500">
            Recurring task templates executed on 5-field cron schedules alongside per-agent heartbeats.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setCreateOpen(true)}
          className="inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-violet-500"
        >
          <Plus className="h-3.5 w-3.5" />
          New Routine
        </button>
      </div>

      {loading ? (
        <div className="h-44 animate-pulse rounded-xl bg-zinc-900" />
      ) : (
        <div className="space-y-6">
          <section className="rounded-xl border border-zinc-800 bg-zinc-900/70 p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-violet-400" />
                <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-300">
                  1-Click Workflow Templates
                </h2>
              </div>
              <span className="text-[11px] text-zinc-500">
                Ready-to-run AI cron automations
              </span>
            </div>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {ROUTINE_TEMPLATES.map((tpl) => (
                <div
                  key={tpl.id}
                  className="flex flex-col justify-between rounded-lg border border-zinc-800 bg-zinc-950/90 p-3.5"
                >
                  <div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-zinc-100">{tpl.name}</span>
                      <span className="rounded bg-zinc-800 px-2 py-0.5 font-mono text-[10px] text-cyan-300">
                        {tpl.scheduleLabel}
                      </span>
                    </div>
                    <p className="mt-1.5 text-[11px] text-zinc-400">{tpl.description}</p>
                  </div>
                  <div className="mt-3 flex items-center gap-2">
                    <button
                      type="button"
                      disabled={launchingTemplateId === tpl.id}
                      onClick={() => void handleOneClickTemplate(tpl)}
                      className="inline-flex items-center gap-1 rounded-md bg-violet-600 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-violet-500 disabled:opacity-50"
                    >
                      <Zap className="h-3 w-3" />
                      {launchingTemplateId === tpl.id ? 'Launching...' : '1-Click Launch'}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleCustomizeTemplate(tpl)}
                      className="rounded-md border border-zinc-700 px-2.5 py-1.5 text-[11px] text-zinc-300 hover:bg-zinc-800"
                    >
                      Customize
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </section>

          <section>
            <h2 className="mb-3 text-xs font-semibold uppercase tracking-wider text-zinc-400">
              Scheduled Work Routines ({routines.length})
            </h2>
            {routines.length === 0 ? (
              <div className="rounded-xl border border-dashed border-zinc-800 bg-zinc-900/40 p-8 text-center">
                <CalendarClock className="mx-auto h-7 w-7 text-zinc-600" />
                <p className="mt-2 text-sm font-medium text-zinc-300">
                  No recurring routines configured
                </p>
                <p className="mt-1 text-xs text-zinc-500">
                  Create a routine to auto-generate recurring tickets and wake an agent on schedule.
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                {routines.map((routine) => (
                  <div
                    key={routine._id}
                    className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-zinc-800 bg-zinc-900 p-4"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <CalendarClock className="h-4 w-4 text-violet-400" />
                        <span className="text-sm font-semibold text-zinc-100">
                          {routine.name}
                        </span>
                        <span className="rounded bg-zinc-800 px-2 py-0.5 font-mono text-[11px] text-cyan-300">
                          {routine.cronExpression}
                        </span>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                            routine.enabled
                              ? 'bg-emerald-500/15 text-emerald-300'
                              : 'bg-zinc-800 text-zinc-500'
                          }`}
                        >
                          {routine.enabled ? 'Active' : 'Paused'}
                        </span>
                      </div>
                      <p className="mt-1 line-clamp-2 text-xs text-zinc-400">
                        {routine.promptTemplate}
                      </p>
                      <div className="mt-2 flex flex-wrap items-center gap-3 text-[11px] text-zinc-500">
                        <span className="inline-flex items-center gap-1">
                          <Bot className="h-3 w-3" />
                          {routine.agentName || 'Agent'} ({routine.agentRole})
                        </span>
                        {routine.lastRunAt && (
                          <span className="inline-flex items-center gap-1">
                            <Clock className="h-3 w-3" />
                            Last run: {new Date(routine.lastRunAt).toLocaleString()}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void handleRunNow(routine)}
                        className="inline-flex items-center gap-1 rounded-md bg-violet-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-violet-500"
                      >
                        <Play className="h-3 w-3" />
                        Run Now
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleToggle(routine)}
                        className="inline-flex items-center gap-1 rounded-md border border-zinc-700 px-2.5 py-1.5 text-xs text-zinc-300 hover:bg-zinc-800"
                      >
                        <Pause className="h-3 w-3" />
                        {routine.enabled ? 'Pause' : 'Enable'}
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDelete(routine._id)}
                        className="rounded-md border border-zinc-800 p-1.5 text-zinc-500 hover:border-red-500/40 hover:text-red-300"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section>
            <h2 className="mb-3 text-xs font-semibold uppercase tracking-wider text-zinc-400">
              Agent Cron Heartbeats ({agentSchedules.length})
            </h2>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {agentSchedules.length === 0 ? (
                <p className="text-xs text-zinc-500">
                  No agent-level cron schedules configured in Org Chart yet.
                </p>
              ) : (
                agentSchedules.map((sched) => (
                  <div
                    key={sched.agentId}
                    className="flex items-center justify-between rounded-xl border border-zinc-800 bg-zinc-900 px-4 py-3"
                  >
                    <div>
                      <p className="text-sm font-medium text-zinc-200">
                        {sched.name}{' '}
                        <span className="text-xs text-zinc-500">({sched.role})</span>
                      </p>
                      <p className="mt-1 font-mono text-xs text-cyan-300">
                        {sched.heartbeatCron || 'No cron expression'}
                      </p>
                    </div>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                        sched.autoHeartbeatEnabled
                          ? 'bg-emerald-500/15 text-emerald-300'
                          : 'bg-zinc-800 text-zinc-500'
                      }`}
                    >
                      {sched.autoHeartbeatEnabled ? 'Auto-cron ON' : 'Auto-cron OFF'}
                    </span>
                  </div>
                ))
              )}
            </div>
          </section>
        </div>
      )}

      {createOpen && (
        <AnimatedDialog
          title="Create Scheduled Routine"
          description="Automatically spawn a task and wake an agent on a 5-field cron schedule."
          onClose={() => setCreateOpen(false)}
        >
          <form onSubmit={handleCreate} className="space-y-4 p-5">
            <label className="block text-xs text-zinc-400">
              Routine Name *
              <input
                required
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder="e.g. Daily QA Backlog Audit"
                className="dialog-input"
                autoFocus
              />
            </label>
            <div className="grid grid-cols-2 gap-3">
              <label className="text-xs text-zinc-400">
                Assigned Agent *
                <select
                  required
                  value={form.agentId}
                  onChange={(e) => setForm({ ...form, agentId: e.target.value })}
                  className="dialog-input"
                >
                  <option value="">Select agent…</option>
                  {agents.map((a) => (
                    <option key={a._id} value={a._id}>
                      {a.name} ({a.role})
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-xs text-zinc-400">
                Cron Schedule *
                <input
                  required
                  value={form.cronExpression}
                  onChange={(e) =>
                    setForm({ ...form, cronExpression: e.target.value })
                  }
                  placeholder="0 9 * * *"
                  className="dialog-input font-mono"
                />
              </label>
            </div>
            <div className="grid grid-cols-3 gap-3">
              <label className="text-xs text-zinc-400">
                Priority
                <select
                  value={form.priority}
                  onChange={(e) =>
                    setForm({ ...form, priority: e.target.value as IssuePriority })
                  }
                  className="dialog-input"
                >
                  <option value="low">Low</option>
                  <option value="medium">Medium</option>
                  <option value="high">High</option>
                  <option value="urgent">Urgent</option>
                </select>
              </label>
              <label className="text-xs text-zinc-400">
                Project
                <select
                  value={form.projectId}
                  onChange={(e) => setForm({ ...form, projectId: e.target.value })}
                  className="dialog-input"
                >
                  <option value="">None</option>
                  {projects.map((p) => (
                    <option key={p._id} value={p._id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-xs text-zinc-400">
                Goal
                <select
                  value={form.goalId}
                  onChange={(e) => setForm({ ...form, goalId: e.target.value })}
                  className="dialog-input"
                >
                  <option value="">None</option>
                  {goals.map((g) => (
                    <option key={g._id} value={g._id}>
                      {g.title}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <label className="block text-xs text-zinc-400">
              Instructions / Task Template *
              <textarea
                required
                rows={4}
                value={form.promptTemplate}
                onChange={(e) =>
                  setForm({ ...form, promptTemplate: e.target.value })
                }
                placeholder="Describe what the agent should execute each time this routine triggers..."
                className="dialog-input"
              />
            </label>
            <div className="flex justify-end gap-2 border-t border-zinc-800 pt-4">
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="rounded-md border border-zinc-700 px-3 py-2 text-xs text-zinc-300"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving || !form.name.trim() || !form.agentId || !form.promptTemplate.trim()}
                className="rounded-md bg-violet-600 px-4 py-2 text-xs font-semibold text-white hover:bg-violet-500 disabled:opacity-50"
              >
                {saving ? 'Creating…' : 'Create Routine'}
              </button>
            </div>
          </form>
        </AnimatedDialog>
      )}
    </div>
  );
}
