import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  CheckCircle2,
  FolderGit2,
  Plus,
  Sparkles,
  Target,
  Trash2,
} from 'lucide-react';
import { apiDelete, apiGet, apiPatch, apiPost } from '../lib/api';
import type { Goal, Issue, Project } from '../types/models';
import AnimatedDialog from '../components/AnimatedDialog';
import TaskPlannerModal from '../components/TaskPlannerModal';
import { useToast } from '../components/ToastProvider';

export default function GoalsPage({ companyId }: { companyId: string }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [goals, setGoals] = useState<Goal[]>([]);
  const [issues, setIssues] = useState<Issue[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [loading, setLoading] = useState(true);
  const [createOpen, setCreateOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [plannerGoalId, setPlannerGoalId] = useState<string | null>(null);

  const [form, setForm] = useState({
    title: '',
    description: '',
    parentGoalId: '',
    status: 'active' as Goal['status'],
    targetDate: '',
  });

  const loadData = useCallback(async () => {
    try {
      const [gRes, iRes, pRes] = await Promise.all([
        apiGet<Goal[]>(`/api/companies/${companyId}/goals`),
        apiGet<Issue[]>(`/api/companies/${companyId}/issues`).catch(() => []),
        apiGet<{ projects: Project[] }>(`/api/companies/${companyId}/projects`).catch(
          () => ({ projects: [] }),
        ),
      ]);
      setGoals(Array.isArray(gRes) ? gRes : []);
      setIssues(Array.isArray(iRes) ? iRes : []);
      setProjects(pRes.projects || []);
    } catch (err) {
      toast.error(
        'Failed to load goals',
        err instanceof Error ? err.message : undefined,
      );
    } finally {
      setLoading(false);
    }
  }, [companyId, toast]);

  useEffect(() => {
    setLoading(true);
    void loadData();
  }, [loadData]);

  const handleCreateGoal = async (e: FormEvent) => {
    e.preventDefault();
    if (!form.title.trim()) return;
    setSaving(true);
    try {
      const created = await apiPost<Goal>(`/api/companies/${companyId}/goals`, {
        title: form.title.trim(),
        description: form.description.trim(),
        parentGoalId: form.parentGoalId || null,
        status: form.status,
        targetDate: form.targetDate || null,
      });
      setGoals((prev) => [...prev, created]);
      void queryClient.invalidateQueries({ queryKey: ['goals', companyId] });
      setCreateOpen(false);
      setForm({
        title: '',
        description: '',
        parentGoalId: '',
        status: 'active',
        targetDate: '',
      });
      toast.success('Goal created', created.title);
    } catch (err) {
      toast.error(
        'Failed to create goal',
        err instanceof Error ? err.message : undefined,
      );
    } finally {
      setSaving(false);
    }
  };

  const handleStatusChange = async (goalId: string, status: Goal['status']) => {
    try {
      const updated = await apiPatch<Goal>(`/api/goals/${goalId}`, { status });
      setGoals((prev) => prev.map((g) => (g._id === goalId ? updated : g)));
      void queryClient.invalidateQueries({ queryKey: ['goals', companyId] });
      toast.success('Goal updated');
    } catch (err) {
      toast.error(
        'Unable to update goal',
        err instanceof Error ? err.message : undefined,
      );
    }
  };

  const handleDeleteGoal = async (goalId: string) => {
    try {
      await apiDelete(`/api/goals/${goalId}`);
      setGoals((prev) => prev.filter((g) => g._id !== goalId));
      void queryClient.invalidateQueries({ queryKey: ['goals', companyId] });
      toast.success('Goal deleted');
    } catch (err) {
      toast.error(
        'Unable to delete goal',
        err instanceof Error ? err.message : undefined,
      );
    }
  };

  const rootGoals = goals.filter(
    (g) => !g.parentGoalId || !goals.some((p) => p._id === g.parentGoalId),
  );

  const renderGoalCard = (goal: Goal, depth = 0, visited = new Set<string>()) => {
    if (visited.has(goal._id)) return null;
    const nextVisited = new Set(visited);
    nextVisited.add(goal._id);
    const linkedIssues = issues.filter((i) => i.goalId === goal._id);
    const doneIssues = linkedIssues.filter((i) => i.status === 'done').length;
    const pct = linkedIssues.length
      ? Math.round((doneIssues / linkedIssues.length) * 100)
      : 0;
    const linkedProjects = projects.filter((p) => p.goalId === goal._id);
    const children = goals.filter((g) => g.parentGoalId === goal._id && !nextVisited.has(g._id));

    return (
      <div key={goal._id} className={depth > 0 ? 'ml-6 border-l border-zinc-800 pl-4' : ''}>
        <div className="rounded-xl border border-zinc-800 bg-zinc-900 p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <Target className="h-4 w-4 shrink-0 text-violet-400" />
                <h3 className="text-sm font-semibold text-zinc-100">
                  {goal.title}
                </h3>
              </div>
              {goal.description && (
                <p className="mt-1.5 text-xs text-zinc-400">{goal.description}</p>
              )}
              <div className="mt-3 flex flex-wrap items-center gap-3 text-[11px] text-zinc-400">
                <span className="inline-flex items-center gap-1">
                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                  {doneIssues}/{linkedIssues.length} issues done ({pct}%)
                </span>
                <span className="inline-flex items-center gap-1">
                  <FolderGit2 className="h-3.5 w-3.5 text-blue-400" />
                  {linkedProjects.length} project{linkedProjects.length === 1 ? '' : 's'}
                </span>
                {goal.targetDate && (
                  <span>
                    Target: {new Date(goal.targetDate).toLocaleDateString()}
                  </span>
                )}
              </div>
            </div>

            <div className="flex items-center gap-2">
              <select
                value={goal.status}
                onChange={(e) =>
                  void handleStatusChange(goal._id, e.target.value as Goal['status'])
                }
                className="rounded-md border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-200"
              >
                <option value="active">Active</option>
                <option value="paused">Paused</option>
                <option value="completed">Completed</option>
                <option value="archived">Archived</option>
              </select>
              <button
                type="button"
                onClick={() => setPlannerGoalId(goal._id)}
                className="inline-flex items-center gap-1.5 rounded-md border border-violet-600/40 bg-violet-600/15 px-2.5 py-1.5 text-xs font-medium text-violet-300 hover:bg-violet-600/25"
              >
                <Sparkles className="h-3.5 w-3.5" />
                Plan Tasks
              </button>
              <button
                type="button"
                onClick={() => void handleDeleteGoal(goal._id)}
                className="rounded-md border border-zinc-800 p-1.5 text-zinc-500 hover:border-red-500/40 hover:text-red-300"
                title="Delete goal"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-zinc-800">
            <div
              className="h-full bg-violet-500 transition-all"
              style={{ width: `${pct}%` }}
            />
          </div>
        </div>

        {children.length > 0 && (
          <div className="mt-3 space-y-3">
            {children.map((child) => renderGoalCard(child, depth + 1, nextVisited))}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="h-full overflow-y-auto bg-zinc-950 p-6">
      <div className="mb-6 flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold text-zinc-100">Company Goals</h1>
          <p className="mt-1 text-xs text-zinc-500">
            Align projects, agent plans, and Kanban tickets to measurable company objectives.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setCreateOpen(true)}
          className="inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-violet-500"
        >
          <Plus className="h-3.5 w-3.5" />
          New Goal
        </button>
      </div>

      {loading ? (
        <div className="space-y-3">
          {[0, 1].map((idx) => (
            <div key={idx} className="h-28 animate-pulse rounded-xl bg-zinc-900" />
          ))}
        </div>
      ) : goals.length === 0 ? (
        <div className="rounded-xl border border-dashed border-zinc-800 bg-zinc-900/40 p-10 text-center">
          <Target className="mx-auto h-8 w-8 text-zinc-600" />
          <p className="mt-3 text-sm font-medium text-zinc-300">No goals defined</p>
          <p className="mt-1 text-xs text-zinc-500">
            Create an objective so your AI workforce stays aligned.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {rootGoals.map((goal) => renderGoalCard(goal))}
        </div>
      )}

      {createOpen && (
        <AnimatedDialog
          title="Create Company Goal"
          description="Attach sub-goals, projects, and AI task plans under a strategic goal."
          onClose={() => setCreateOpen(false)}
        >
          <form onSubmit={handleCreateGoal} className="space-y-4 p-5">
            <label className="block text-xs text-zinc-400">
              Goal Title *
              <input
                required
                maxLength={200}
                value={form.title}
                onChange={(e) => setForm({ ...form, title: e.target.value })}
                placeholder="e.g. Reach $10k MRR with autonomous outreach"
                className="dialog-input"
                autoFocus
              />
            </label>
            <label className="block text-xs text-zinc-400">
              Description
              <textarea
                rows={3}
                maxLength={2000}
                value={form.description}
                onChange={(e) => setForm({ ...form, description: e.target.value })}
                className="dialog-input"
              />
            </label>
            <div className="grid grid-cols-2 gap-3">
              <label className="text-xs text-zinc-400">
                Parent Goal
                <select
                  value={form.parentGoalId}
                  onChange={(e) => setForm({ ...form, parentGoalId: e.target.value })}
                  className="dialog-input"
                >
                  <option value="">None (Top-level)</option>
                  {goals.map((g) => (
                    <option key={g._id} value={g._id}>
                      {g.title}
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-xs text-zinc-400">
                Target Date
                <input
                  type="date"
                  value={form.targetDate}
                  onChange={(e) => setForm({ ...form, targetDate: e.target.value })}
                  className="dialog-input"
                />
              </label>
            </div>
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
                disabled={saving || !form.title.trim()}
                className="rounded-md bg-violet-600 px-4 py-2 text-xs font-semibold text-white hover:bg-violet-500 disabled:opacity-50"
              >
                {saving ? 'Saving…' : 'Create Goal'}
              </button>
            </div>
          </form>
        </AnimatedDialog>
      )}

      {plannerGoalId && (
        <TaskPlannerModal
          companyId={companyId}
          open={Boolean(plannerGoalId)}
          initialGoalId={plannerGoalId}
          onClose={() => {
            setPlannerGoalId(null);
            void loadData();
          }}
        />
      )}
    </div>
  );
}
